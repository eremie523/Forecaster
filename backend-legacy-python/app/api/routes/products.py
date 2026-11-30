"""
FR-040 (MVP subset). Kept deliberately thin -- this route exists right now
mainly to prove the auth -> JWT -> RLS-scoped session chain works end to end
before any real import/forecast logic is built on top of it.
"""

import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import get_current_tenant_db
from app.models.master_data import Product

router = APIRouter(prefix="/products", tags=["products"])


class ProductCreate(BaseModel):
    sku: str
    name: str
    category: str | None = None
    case_pack_size: int = 1


class ProductOut(BaseModel):
    id: uuid.UUID
    sku: str
    name: str
    category: str | None
    case_pack_size: int

    class Config:
        from_attributes = True


@router.get("", response_model=list[ProductOut])
def list_products(db: Session = Depends(get_current_tenant_db)):
    return db.query(Product).order_by(Product.sku).all()


@router.post("", response_model=ProductOut, status_code=201)
def create_product(body: ProductCreate, db: Session = Depends(get_current_tenant_db)):
    # tenant_id intentionally NOT taken from the request -- RLS reads it from
    # the session's app.current_tenant, and inserts must set it explicitly.
    current_tenant_id = db.execute(text("SELECT current_setting('app.current_tenant')::uuid")).scalar()
    product = Product(
        tenant_id=current_tenant_id,
        sku=body.sku,
        name=body.name,
        category=body.category,
        case_pack_size=body.case_pack_size,
    )
    db.add(product)
    db.commit()
    db.refresh(product)
    return product
