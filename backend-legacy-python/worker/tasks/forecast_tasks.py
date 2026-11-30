"""
FR-050/051/052/053: baseline + quantile forecast per product-location series.
Stubbed pending build steps 3-4 (see README).
"""

from worker.celery_app import celery_app


@celery_app.task(
    name="forecast.run_for_tenant",
    autoretry_for=(Exception,),
    retry_backoff=True,
    max_retries=3,
)
def run_forecast_for_tenant(tenant_id: str) -> dict:
    """
    Computes baseline (seasonal-naive, moving average) forecasts for every
    active product-location series, then the LightGBM quantile model, falls
    back to the better baseline per FR-053, and stores results against a new
    ForecastRun. Not yet implemented -- build steps 3 and 4.
    """
    raise NotImplementedError("Forecasting pipeline: build steps 3-4")
