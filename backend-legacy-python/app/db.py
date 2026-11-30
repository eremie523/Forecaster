"""
Database engine, session, and the row-level-security tenant context.

Tenant isolation (FR-006, NFR-040/041/042) is enforced at the Postgres layer,
not by remembering a WHERE tenant_id = ... clause on every query. Every
tenant-scoped table has RLS enabled with a policy like:

    CREATE POLICY tenant_isolation ON products
        USING (tenant_id = current_setting('app.current_tenant')::uuid);

`set_tenant_context` below sets that session variable for the lifetime of a
single request. If a request handler forgets to call it, RLS denies all rows
by default rather than leaking them -- fail closed, not fail open.
"""

from contextlib import contextmanager
from uuid import UUID

from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings

engine = create_engine(settings.database_url, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


def get_db():
    """FastAPI dependency: plain session, no tenant context set.

    Use only for tenant-creation (signup) and platform-level admin paths.
    Every other route should use `get_tenant_db`.
    """
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_tenant_db_factory(tenant_id: UUID):
    """Returns a FastAPI dependency that yields a session scoped to tenant_id.

    Used indirectly via app.api.deps.get_current_tenant_db, which pulls the
    tenant id off the authenticated JWT -- routes never pass a tenant id
    themselves, so there is no code path where a handler can pick the wrong one.
    """

    def _get_db():
        db = SessionLocal()
        try:
            db.execute(text("SET LOCAL app.current_tenant = :tid"), {"tid": str(tenant_id)})
            yield db
        finally:
            db.close()

    return _get_db


@contextmanager
def tenant_session(tenant_id: UUID):
    """Context-manager version for use in Celery tasks (no FastAPI DI there)."""
    db = SessionLocal()
    try:
        db.execute(text("SET LOCAL app.current_tenant = :tid"), {"tid": str(tenant_id)})
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
