"""
ML worker process: claims pending forecast runs from Postgres and executes
them. Run as `python -m foresight_ml.worker`.

Each run: load the tenant's data (RLS-scoped) -> backtest + champion
selection + final forecast (pipeline.run) -> write forecasts, per-series
evaluations and run metrics -> status 'forecasted', which the Bun worker
picks up to turn into recommendations.

No transaction is held open while the model trains: data is read in one
short transaction and results are written in another.
"""

from __future__ import annotations

import logging
import signal
import time
import traceback

import numpy as np

from . import db
from .config import ForecastConfig, WorkerSettings
from .inputs import build_context
from .pipeline import run as run_pipeline

log = logging.getLogger("foresight_ml.worker")


class NonRetryable(Exception):
    """A failure retrying won't fix (e.g. no sales history yet)."""


_stopping = False


def _stop(signum, _frame):
    global _stopping
    log.info("signal %s received; finishing the current run, then exiting", signum)
    _stopping = True


def process(conn, run: db.ClaimedRun, settings: WorkerSettings) -> None:
    t0 = time.perf_counter()
    cfg = ForecastConfig(horizon_days=run.horizon_days, use_weather=settings.weather_enabled)

    data = db.load_tenant_data(conn, run.tenant_id)
    if data.sales.empty:
        raise NonRetryable("No sales history -- import sales before running a forecast")

    cache = db.load_weather_cache(conn) if cfg.use_weather else {}
    ctx, fetched = build_context(data, cfg, cache)
    db.save_weather_cache(conn, fetched)

    result = run_pipeline(ctx, cfg)
    # How many series actually got climate features (locations need lat/long).
    weather_series = int((~np.isnan(ctx.weather.temp_mean[:, 1:])).any(axis=1).sum())
    db.save_result(
        conn,
        run,
        result,
        product_ids=ctx.panel.series["product_id"].tolist(),
        location_ids=ctx.panel.series["location_id"].tolist(),
        extra_metrics={"weather_series": weather_series, "total_seconds": round(time.perf_counter() - t0, 1)},
        keep_runs=settings.keep_runs_with_forecasts,
    )
    m = result.metrics
    log.info(
        "run %s (tenant %s): %d series, WAPE model=%s seasonal=%s, champions=%s, %.0fs",
        run.id, run.tenant_id, m["series"], _fmt(m["wape"]["lightgbm_quantile"]),
        _fmt(m["wape"]["baseline_seasonal_naive"]), m["chosen_counts"], time.perf_counter() - t0,
    )


def _fmt(x):
    return "-" if x is None else f"{100 * x:.1f}%"


def main() -> None:
    import sys

    once = "--once" in sys.argv  # process everything pending, then exit (tests / one-off runs)
    logging.basicConfig(level=logging.INFO, format="[ml] %(asctime)s %(levelname)s %(name)s: %(message)s")
    settings = WorkerSettings.from_env()
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    log.info("ML worker started (weather=%s, poll=%ss)", settings.weather_enabled, settings.poll_seconds)

    conn = None
    while not _stopping:
        try:
            if conn is None or conn.closed:
                conn = db.connect(settings.database_url)
            run = db.claim_run(conn, settings.lease_minutes)
            if run is None:
                if once:
                    break
                time.sleep(settings.poll_seconds)
                continue
            log.info("claimed run %s for tenant %s (attempt %d)", run.id, run.tenant_id, run.attempts)
            try:
                process(conn, run, settings)
            except Exception as e:  # noqa: BLE001 -- every failure is recorded on the run
                log.error("run %s failed:\n%s", run.id, traceback.format_exc())
                if conn.closed or conn.broken:
                    conn = db.connect(settings.database_url)
                status = db.fail_run(conn, run, f"{type(e).__name__}: {e}", settings.max_attempts,
                                     retryable=not isinstance(e, NonRetryable))
                log.info("run %s -> %s", run.id, status)
        except Exception:  # noqa: BLE001 -- DB down etc.: back off and reconnect
            log.error("worker loop error:\n%s", traceback.format_exc())
            if conn is not None and not conn.closed:
                conn.close()
            conn = None
            time.sleep(max(settings.poll_seconds, 5))
    if conn is not None and not conn.closed:
        conn.close()
    log.info("ML worker stopped")


if __name__ == "__main__":
    main()
