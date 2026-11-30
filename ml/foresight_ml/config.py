"""Forecast pipeline configuration and the versions recorded on every run (FR-064)."""

from __future__ import annotations

import os
from dataclasses import dataclass

# Bump MODEL_VERSION when the model/training procedure changes, and
# FEATURE_SET_VERSION when features change, so every stored forecast can be
# traced to exactly what produced it.
MODEL_VERSION = "lgbm-quantile-v1"
FEATURE_SET_VERSION = "fs-v1"

METHOD_MODEL = "lightgbm_quantile"
METHOD_SEASONAL = "baseline_seasonal_naive"
METHOD_MOVING_AVG = "baseline_moving_average"
METHODS = (METHOD_MODEL, METHOD_SEASONAL, METHOD_MOVING_AVG)

QUANTILES = (0.1, 0.5, 0.9)


@dataclass(frozen=True)
class ForecastConfig:
    # How far ahead every run forecasts. Long enough to see the next season
    # coming, so "order heaters before winter" falls out of the forecast.
    horizon_days: int = 180
    # Backtest: n_folds non-overlapping windows of eval_days each, ending at the
    # end of history. 56 days covers lead time + review period for typical
    # suppliers -- the part of the forecast replenishment actually acts on.
    eval_days: int = 56
    n_folds: int = 3
    # A series needs this much history at an origin before the model is used
    # for it (the level features need a few weeks to mean anything).
    min_history_days: int = 56
    # Training examples are generated from origins this many days apart.
    origin_step_days: int = 7
    # Cap on training rows per model fit; horizons are subsampled to fit.
    # Rows from one origin at neighbouring horizons are near-duplicates, so a
    # few hundred thousand is plenty -- and fit time is linear in this.
    max_train_rows: int = 250_000
    # FR-054 (flag only for MVP): share of days with a sale in the last year below this.
    intermittent_threshold: float = 0.2
    use_weather: bool = True
    seed: int = 7


@dataclass(frozen=True)
class WorkerSettings:
    database_url: str
    weather_enabled: bool
    poll_seconds: float
    max_attempts: int
    lease_minutes: int
    keep_runs_with_forecasts: int

    @staticmethod
    def from_env() -> "WorkerSettings":
        url = os.environ.get("DATABASE_URL")
        if not url:
            raise SystemExit("DATABASE_URL is not set")
        return WorkerSettings(
            database_url=url,
            weather_enabled=os.environ.get("WEATHER_ENABLED", "true").lower() == "true",
            poll_seconds=float(os.environ.get("ML_POLL_SECONDS", "5")),
            max_attempts=int(os.environ.get("ML_MAX_ATTEMPTS", "3")),
            lease_minutes=int(os.environ.get("ML_LEASE_MINUTES", "120")),
            keep_runs_with_forecasts=int(os.environ.get("ML_KEEP_RUNS", "3")),
        )
