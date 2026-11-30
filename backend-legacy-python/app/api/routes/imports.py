"""
FR-020/022/024/025/026/029 (MVP subset). Two-step flow:

  1. POST /imports/sales-history  -- upload, validate, return the FR-026
     data-quality report. Nothing is written to sales_transactions yet.
  2. POST /imports/{id}/commit    -- explicit confirmation; writes exactly
     the rows the report said would be accepted, nothing more.

MVP simplification: validation runs synchronously in the request rather than
via the Celery task in worker/tasks/import_tasks.py. That task stub is the
right shape for NFR-005's 1,000,000-row / 5-minute target at production
scale; for demo-sized files (thousands of rows) synchronous is simpler and
avoids building a polling UI before there's a reason to. Swap this route to
enqueue the Celery task once real customer file sizes make that necessary.
"""

import hashlib
import uuid
from pathlib import Path

import pandas as pd
from fastapi import APIRouter, Depends, HTTPException, UploadFile, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import get_current_tenant_db
from app.config import settings
from app.models.master_data import Location, Product
from app.models.sales import Import, SalesTransaction
from app.services.import_validation import (
    FileLevelRejection,
    REQUIRED_FIELDS,
    check_date_format_unambiguous,
    detect_column_mapping,
    validate_and_classify,
)

router = APIRouter(prefix="/imports", tags=["imports"])

MAX_UPLOAD_BYTES = 200 * 1024 * 1024  # FR-020: 200MB cap


@router.post("/sales-history", status_code=status.HTTP_200_OK)
async def upload_sales_history(
    file: UploadFile,
    db: Session = Depends(get_current_tenant_db),
):
    contents = await file.read()
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 200MB limit")

    content_hash = hashlib.sha256(contents).hexdigest()

    # FR-029: duplicate-file detection by content hash, scoped to this tenant via RLS.
    existing = db.query(Import).filter(Import.content_hash == content_hash).first()
    if existing:
        raise HTTPException(
            status_code=409,
            detail=f"Identical file already imported (import_id={existing.id}, status={existing.status})",
        )

    try:
        if file.filename.endswith(".xlsx"):
            df = pd.read_excel(pd.io.common.BytesIO(contents))
        else:
            df = pd.read_csv(pd.io.common.BytesIO(contents))
    except Exception as e:
        raise HTTPException(status_code=422, detail=f"Could not parse file: {e}")

    mapping = detect_column_mapping(list(df.columns))
    missing = [f for f in REQUIRED_FIELDS if mapping.get(f) is None]
    if missing:
        # FR-024: reject the whole file, no partial commit, on unmapped required fields.
        raise HTTPException(
            status_code=422,
            detail={
                "reason": "unmapped_required_fields",
                "missing_fields": missing,
                "detected_mapping": mapping,
            },
        )

    try:
        check_date_format_unambiguous(df[mapping["transaction_date"]].astype(str).tolist())
    except FileLevelRejection as e:
        raise HTTPException(status_code=422, detail={"reason": e.reason, "detail": e.detail})

    known_skus = {row[0] for row in db.query(Product.sku).all()}
    known_locations = {row[0] for row in db.query(Location.code).all()}

    accepted_df, report = validate_and_classify(df, mapping, known_skus, known_locations)

    upload_dir = Path(settings.upload_dir)
    upload_dir.mkdir(parents=True, exist_ok=True)
    import_id = uuid.uuid4()
    staging_path = upload_dir / f"{import_id}.parquet"
    accepted_df.to_parquet(staging_path)

    current_tenant_id = db.execute(text("SELECT current_setting('app.current_tenant')::uuid")).scalar()
    record = Import(
        id=import_id,
        tenant_id=current_tenant_id,
        filename=file.filename,
        content_hash=content_hash,
        status="validated",
        column_mapping=mapping,
        quality_report=report.to_dict(),
        staging_path=str(staging_path),
        rows_accepted=report.rows_accepted,
        rows_rejected=report.rows_rejected,
    )
    db.add(record)
    db.commit()

    return {"import_id": str(import_id), "status": "validated", "quality_report": report.to_dict()}


@router.post("/{import_id}/commit", status_code=status.HTTP_200_OK)
def commit_import(import_id: uuid.UUID, db: Session = Depends(get_current_tenant_db)):
    """FR-026: explicit confirmation required before any data is committed."""
    record = db.query(Import).filter(Import.id == import_id).first()
    if not record:
        raise HTTPException(status_code=404, detail="Import not found")
    if record.status != "validated":
        raise HTTPException(status_code=409, detail=f"Import is in status '{record.status}', not committable")

    accepted_df = pd.read_parquet(record.staging_path)

    sku_to_id = {row.sku: row.id for row in db.query(Product.id, Product.sku).all()}
    loc_to_id = {row.code: row.id for row in db.query(Location.id, Location.code).all()}

    # FR-024/NFR-023: atomic -- build every row first, insert in one flush, or
    # none at all. A failure here rolls back the whole transaction.
    rows = [
        SalesTransaction(
            tenant_id=record.tenant_id,
            product_id=sku_to_id[row.sku],
            location_id=loc_to_id[row.location_code],
            transaction_date=row.transaction_date_parsed.date(),
            quantity=int(row.qty_sold_numeric),
            source_import_id=record.id,
        )
        for row in accepted_df.itertuples()
    ]
    db.bulk_save_objects(rows)

    record.status = "committed"
    db.commit()

    Path(record.staging_path).unlink(missing_ok=True)

    return {"import_id": str(import_id), "status": "committed", "rows_committed": len(rows)}
