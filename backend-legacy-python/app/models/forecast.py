import uuid
from datetime import date, datetime, timezone

from sqlalchemy import Date, DateTime, ForeignKey, Numeric, String
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


class ForecastRun(Base):
    """FR-064: every stored forecast traces back to the model/feature version that produced it."""

    __tablename__ = "forecast_runs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("tenants.id"), nullable=False)
    model_version: Mapped[str] = mapped_column(String(64), nullable=False)
    feature_set_version: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="pending")  # pending | running | completed | failed
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Forecast(Base):
    """FR-050/051: one row per product-location-date, quantiles at p10/p50/p90.

    method distinguishes 'baseline_seasonal_naive' / 'baseline_moving_average' / 'lightgbm_quantile'
    so FR-053's fallback logic (use best-performing baseline if the model doesn't beat it) is a
    query, not a separate code path.
    """

    __tablename__ = "forecasts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("tenants.id"), nullable=False)
    run_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("forecast_runs.id"), nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("products.id"), nullable=False)
    location_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("locations.id"), nullable=False)
    forecast_date: Mapped[date] = mapped_column(Date, nullable=False)
    method: Mapped[str] = mapped_column(String(32), nullable=False)
    q10: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    q50: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    q90: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Recommendation(Base):
    """FR-080-089 (MVP subset). `explanation` holds the FR-075 structured explanation object
    (forecast demand/range, current stock, lead time + source, safety stock, service level,
    method) as JSONB so the UI can render it without a second query.
    """

    __tablename__ = "recommendations"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("tenants.id"), nullable=False)
    run_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("forecast_runs.id"), nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("products.id"), nullable=False)
    location_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("locations.id"), nullable=False)
    safety_stock: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    reorder_point: Mapped[float] = mapped_column(Numeric(12, 3), nullable=False)
    recommended_quantity: Mapped[int] = mapped_column(nullable=False)
    approved_quantity: Mapped[int | None] = mapped_column(nullable=True)
    projected_stockout_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    order_by_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="pending")  # pending | approved | edited | dismissed
    explanation: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
