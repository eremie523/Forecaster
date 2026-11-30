"""FR-044 (MVP subset: code/name/lat/long only, no per-location settings yet)."""

import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import get_current_tenant_db
from app.models.master_data import Location

router = APIRouter(prefix="/locations", tags=["locations"])


class LocationCreate(BaseModel):
    code: str
    name: str
    latitude: float | None = None
    longitude: float | None = None


class LocationOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    latitude: float | None
    longitude: float | None

    class Config:
        from_attributes = True


@router.get("", response_model=list[LocationOut])
def list_locations(db: Session = Depends(get_current_tenant_db)):
    return db.query(Location).order_by(Location.code).all()


@router.post("", response_model=LocationOut, status_code=201)
def create_location(body: LocationCreate, db: Session = Depends(get_current_tenant_db)):
    current_tenant_id = db.execute(text("SELECT current_setting('app.current_tenant')::uuid")).scalar()
    location = Location(
        tenant_id=current_tenant_id,
        code=body.code,
        name=body.name,
        latitude=body.latitude,
        longitude=body.longitude,
    )
    db.add(location)
    db.commit()
    db.refresh(location)
    return location
