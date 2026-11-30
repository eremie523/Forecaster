"""
Every non-auth route depends on `get_current_tenant_db`, never on `get_db`
directly. That's the whole point: a route handler physically cannot query
without a tenant context, and the tenant context comes only from the JWT --
never from a request body or query param -- so there is no path where a
handler accidentally scopes to the wrong tenant.
"""

from uuid import UUID

from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import decode_access_token
from app.db import SessionLocal

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")


class CurrentUser:
    def __init__(self, user_id: UUID, tenant_id: UUID, role: str):
        self.user_id = user_id
        self.tenant_id = tenant_id
        self.role = role


def get_current_user(token: str = Depends(oauth2_scheme)) -> CurrentUser:
    try:
        payload = decode_access_token(token)
        return CurrentUser(
            user_id=UUID(payload["sub"]),
            tenant_id=UUID(payload["tenant_id"]),
            role=payload["role"],
        )
    except Exception:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token")


def get_current_tenant_db(current_user: CurrentUser = Depends(get_current_user)) -> Session:
    db = SessionLocal()
    try:
        db.execute(text("SET LOCAL app.current_tenant = :tid"), {"tid": str(current_user.tenant_id)})
        yield db
    finally:
        db.close()


def require_owner(current_user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    if current_user.role != "owner":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Owner role required")
    return current_user
