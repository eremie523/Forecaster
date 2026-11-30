"""
FR-024/025/026/029: validate-then-commit, never partial. Stubbed pending
build step 2 (see README) -- the shape here is what the FastAPI upload route
will enqueue once the column-mapping UI exists.
"""

from uuid import UUID

from worker.celery_app import celery_app


@celery_app.task(
    name="import.validate_and_commit",
    autoretry_for=(Exception,),
    retry_backoff=True,
    max_retries=3,
)
def validate_and_commit_import(tenant_id: str, import_id: str, column_mapping: dict) -> dict:
    """
    Reads the uploaded file for `import_id`, validates every row (FR-025),
    and either commits all rows or none (FR-024, NFR-023). Not yet
    implemented -- placeholder so the queue/task wiring can be exercised
    before the real validation logic is written.
    """
    raise NotImplementedError("Import validation pipeline: build step 2")
