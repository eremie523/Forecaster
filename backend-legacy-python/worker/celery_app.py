from celery import Celery

from app.config import settings

celery_app = Celery(
    "foresight",
    broker=settings.redis_url,
    backend=settings.redis_url,
    include=["worker.tasks.import_tasks", "worker.tasks.forecast_tasks"],
)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
    # NFR-022: transient failures retry with backoff, max 3 attempts, before
    # a permanent failure is recorded -- set per-task via autoretry_for.
)
