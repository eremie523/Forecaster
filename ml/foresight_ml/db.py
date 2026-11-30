"""
Postgres access for the ML worker -- same tenant-isolation rules as the Bun
API (backend/src/db.ts):

  * Tenant data is only ever read or written inside `tenant_tx`, which sets
    app.current_tenant for the transaction and drops to the unprivileged
    foresight_app role, so row-level security binds even though the
    connection user is a superuser in dev.
  * The only things done outside a tenant transaction are claiming a job
    (through the claim_forecast_run() SECURITY DEFINER function -- the worker
    can't know whose run is next until it has claimed it) and the public
    weather_normals cache, which isn't tenant data.
"""

from __future__ import annotations

import json
import math
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import timedelta

import numpy as np
import pandas as pd
import psycopg

from .config import FEATURE_SET_VERSION, MODEL_VERSION
from .inputs import TenantData
from .pipeline import RunResult

INSERT_CHUNK = 50_000


@dataclass
class ClaimedRun:
    id: str
    tenant_id: str
    horizon_days: int
    attempts: int


def connect(url: str) -> psycopg.Connection:
    return psycopg.connect(url, autocommit=False)


@contextmanager
def tenant_tx(conn: psycopg.Connection, tenant_id: str):
    with conn.transaction():
        conn.execute("SELECT set_config('app.current_tenant', %s, true)", (tenant_id,))
        conn.execute("SET LOCAL ROLE foresight_app")
        yield conn


def claim_run(conn: psycopg.Connection, lease_minutes: int) -> ClaimedRun | None:
    with conn.transaction():
        row = conn.execute(
            "SELECT id::text, tenant_id::text, horizon_days, attempts "
            "FROM claim_forecast_run('pending', 'running', %s::interval)",
            (f"{lease_minutes} minutes",),
        ).fetchone()
    return ClaimedRun(*row) if row else None


# --- reading ------------------------------------------------------------------------


def load_tenant_data(conn: psycopg.Connection, tenant_id: str) -> TenantData:
    with tenant_tx(conn, tenant_id):
        # Daily totals per series, aggregated in SQL rather than shipping every row.
        sales = conn.execute(
            """
            SELECT product_id::text, location_id::text, transaction_date, SUM(quantity)::float8
            FROM sales_transactions
            GROUP BY 1, 2, 3
            """
        ).fetchall()
        products = conn.execute("SELECT id::text, sku, category FROM products").fetchall()
        locations = conn.execute(
            "SELECT id::text, code, latitude::float8, longitude::float8 FROM locations"
        ).fetchall()
        country_row = conn.execute("SELECT country FROM tenants WHERE id = %s", (tenant_id,)).fetchone()

    return TenantData(
        sales=pd.DataFrame(sales, columns=["product_id", "location_id", "date", "qty"]).astype({"date": "datetime64[ns]"}),
        products=pd.DataFrame(products, columns=["product_id", "sku", "category"]),
        locations=pd.DataFrame(locations, columns=["location_id", "location_code", "lat", "lon"]),
        country=(country_row[0] if country_row else None) or "NG",
    )


def load_weather_cache(conn: psycopg.Connection) -> dict[tuple[float, float], pd.DataFrame]:
    with conn.transaction():
        rows = conn.execute(
            "SELECT lat_key::float8, lon_key::float8, day_of_year, temp_mean_c, temp_max_c, temp_min_c, precip_mm "
            "FROM weather_normals"
        ).fetchall()
    if not rows:
        return {}
    df = pd.DataFrame(rows, columns=["lat", "lon", "day_of_year", "temp_mean_c", "temp_max_c", "temp_min_c", "precip_mm"])
    return {(lat, lon): g.drop(columns=["lat", "lon"]).sort_values("day_of_year") for (lat, lon), g in df.groupby(["lat", "lon"])}


def save_weather_cache(conn: psycopg.Connection, fetched: dict[tuple[float, float], pd.DataFrame]) -> None:
    if not fetched:
        return
    with conn.transaction():
        with conn.cursor() as cur:
            cur.executemany(
                """
                INSERT INTO weather_normals (lat_key, lon_key, day_of_year, temp_mean_c, temp_max_c, temp_min_c, precip_mm)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (lat_key, lon_key, day_of_year) DO UPDATE SET
                    temp_mean_c = EXCLUDED.temp_mean_c, temp_max_c = EXCLUDED.temp_max_c,
                    temp_min_c = EXCLUDED.temp_min_c, precip_mm = EXCLUDED.precip_mm, fetched_at = now()
                """,
                [
                    (lat, lon, int(r.day_of_year), float(r.temp_mean_c), float(r.temp_max_c), float(r.temp_min_c), float(r.precip_mm))
                    for (lat, lon), df in fetched.items()
                    for r in df.itertuples()
                ],
            )


# --- writing ------------------------------------------------------------------------


def _clean(x):
    """JSON-safe: NaN/inf -> None, numpy scalars -> Python."""
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    if isinstance(x, (np.floating, float)):
        return None if not math.isfinite(float(x)) else float(x)
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


def save_result(conn: psycopg.Connection, run: ClaimedRun, result: RunResult, product_ids: list[str],
                location_ids: list[str], extra_metrics: dict, keep_runs: int) -> None:
    """Writes forecasts + evaluations and marks the run 'forecasted', atomically."""
    S, H = result.q50.shape
    dates = [d.date() for d in result.forecast_dates]

    with tenant_tx(conn, run.tenant_id):
        # Idempotent on retry: a previous attempt's rows (if it died after
        # writing) are replaced, never duplicated.
        conn.execute("DELETE FROM forecasts WHERE run_id = %s", (run.id,))
        conn.execute("DELETE FROM series_evaluations WHERE run_id = %s", (run.id,))

        # Bulk insert via unnest() arrays -- COPY FROM isn't allowed on tables with RLS.
        series_rows = np.repeat(np.arange(S), H)
        day_cols = np.tile(np.arange(H), S)
        cols = {
            "product_id": [product_ids[i] for i in series_rows],
            "location_id": [location_ids[i] for i in series_rows],
            "forecast_date": [dates[j] for j in day_cols],
            "method": [str(result.chosen_method[i]) for i in series_rows],
            **{q: np.round(getattr(result, q).reshape(-1), 3).tolist() for q in ("q10", "q50", "q90", "mean")},
        }
        n = S * H
        for lo in range(0, n, INSERT_CHUNK):
            hi = min(lo + INSERT_CHUNK, n)
            conn.execute(
                """
                INSERT INTO forecasts (tenant_id, run_id, product_id, location_id, forecast_date, method, q10, q50, q90, mean)
                SELECT %s::uuid, %s::uuid, t.p, t.l, t.d, t.m, t.q10, t.q50, t.q90, t.mean
                FROM unnest(%s::uuid[], %s::uuid[], %s::date[], %s::text[], %s::numeric[], %s::numeric[], %s::numeric[], %s::numeric[])
                     AS t(p, l, d, m, q10, q50, q90, mean)
                """,
                (run.tenant_id, run.id, *(cols[c][lo:hi] for c in ("product_id", "location_id", "forecast_date", "method", "q10", "q50", "q90", "mean"))),
            )

        ev = result.evaluations
        with conn.cursor() as cur:
            cur.executemany(
                """
                INSERT INTO series_evaluations (tenant_id, run_id, product_id, location_id, chosen_method,
                    mae_model, mae_seasonal, mae_moving_avg, actual_total, eval_points, coverage_80,
                    history_days, nonzero_share, intermittent, low_confidence)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                [
                    tuple(_clean(v) for v in (
                        run.tenant_id, run.id, r.product_id, r.location_id, r.chosen_method,
                        r.mae_model, r.mae_seasonal, r.mae_moving_avg, r.actual_total, r.eval_points,
                        r.coverage_80, r.history_days, r.nonzero_share, r.intermittent, r.low_confidence,
                    ))
                    for r in ev.itertuples()
                ],
            )

        metrics = _clean({**result.metrics, **extra_metrics,
                          # a ranked list, not an object: JSONB doesn't preserve key order
                          "top_features": [[k, v] for k, v in list(result.feature_importance.items())[:10]]})
        conn.execute(
            """
            UPDATE forecast_runs
            SET status = 'forecasted', model_version = %s, feature_set_version = %s,
                history_end_date = %s, metrics = %s::jsonb, attempts = 0, available_at = now(), error = NULL
            WHERE id = %s
            """,
            (MODEL_VERSION, FEATURE_SET_VERSION, result.history_end.date(), json.dumps(metrics), run.id),
        )

        # Keep the forecast rows of only the most recent runs; older runs keep
        # their summary row and evaluations (small) for accuracy history.
        conn.execute(
            """
            DELETE FROM forecasts WHERE run_id IN (
                SELECT id FROM forecast_runs
                WHERE status IN ('forecasted', 'recommending', 'completed') AND id <> %s
                ORDER BY created_at DESC OFFSET %s
            )
            """,
            (run.id, max(keep_runs - 1, 0)),
        )


def fail_run(conn: psycopg.Connection, run: ClaimedRun, error: str, max_attempts: int, retryable: bool) -> str:
    """NFR-022: retry with exponential backoff (2, 4, 8... minutes) up to max_attempts, then fail."""
    give_up = not retryable or run.attempts >= max_attempts
    status = "failed" if give_up else "pending"
    backoff = timedelta(minutes=2**run.attempts)
    with tenant_tx(conn, run.tenant_id):
        conn.execute(
            """
            UPDATE forecast_runs
            SET status = %s, error = %s,
                available_at = CASE WHEN %s THEN now() ELSE now() + %s END,
                completed_at = CASE WHEN %s THEN now() ELSE NULL END
            WHERE id = %s
            """,
            (status, error[:4000], give_up, backoff, give_up, run.id),
        )
    return status
