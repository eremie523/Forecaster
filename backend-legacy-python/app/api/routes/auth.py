from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, EmailStr
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import create_access_token, hash_password, verify_password
from app.db import get_db
from app.models.tenant import Tenant, User, UserRole

router = APIRouter(prefix="/auth", tags=["auth"])


class SignupRequest(BaseModel):
    company_name: str
    email: EmailStr
    password: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


@router.post("/signup", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def signup(body: SignupRequest, db: Session = Depends(get_db)):
    """FR-001 (MVP subset: no email verification yet -- see docs/mvp-scope.md)."""
    existing = db.query(User).filter(User.email == body.email).first()
    if existing:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email already registered")

    tenant = Tenant(name=body.company_name)
    db.add(tenant)
    db.flush()  # get tenant.id without committing yet

    # `users` has RLS forced -- the insert below needs the tenant context set
    # for THIS transaction, or the WITH CHECK clause rejects it. `tenants`
    # itself carries no RLS (it's the boundary), so this is the one place
    # in the app that legitimately sets a tenant context before the tenant
    # "exists" from the caller's point of view.
    db.execute(text("SET LOCAL app.current_tenant = :tid"), {"tid": str(tenant.id)})

    user = User(
        tenant_id=tenant.id,
        email=body.email,
        hashed_password=hash_password(body.password),
        role=UserRole.OWNER,
    )
    db.add(user)
    db.commit()

    token = create_access_token(user.id, tenant.id, user.role.value)
    return TokenResponse(access_token=token)


@router.post("/login", response_model=TokenResponse)
def login(form_data: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = db.query(User).filter(User.email == form_data.username).first()
    if not user or not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Incorrect email or password")

    token = create_access_token(user.id, user.tenant_id, user.role.value)
    return TokenResponse(access_token=token)
