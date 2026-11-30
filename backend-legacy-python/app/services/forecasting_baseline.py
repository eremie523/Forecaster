"""
FR-052/053: baseline forecast methods, computed for every product-location
series before the ML model runs. These aren't a placeholder to delete later
-- FR-053 requires the system to fall back to whichever baseline performs
best whenever the ML model doesn't beat it, for the life of the product.
That means the baselines have to be genuinely competent, not a strawman.

Two methods:
  seasonal_naive     -- demand on this date = demand on the same date last
                         year (or the closest available year), the standard
                         baseline for series with real seasonality.
  moving_average     -- trailing N-day average, better for series too short
                         or too sparse to have an established yearly pattern.

Both return a point forecast plus a naive dispersion-based quantile band
(FR-050/051 want q10/q50/q90) -- a real quantile regression comes later
(build step 4); until then the spread is estimated from the historical
residual distribution of the chosen method, which is honest about
uncertainty without requiring the ML model to exist yet.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import pandas as pd


@dataclass
class BaselineForecast:
    forecast_date: date
    method: str
    q10: float
    q50: float
    q90: float


def _daily_series(transactions: pd.DataFrame, start: date, end: date) -> pd.Series:
    """Turns sparse transaction rows into a dense daily series, zero-filled
    on days with no sale -- required for both methods below to see true gaps
    (including the stockout case) rather than skipping over them."""
    idx = pd.date_range(start, end, freq="D")
    daily = transactions.groupby("transaction_date")["quantity"].sum()
    daily.index = pd.to_datetime(daily.index)
    return daily.reindex(idx, fill_value=0)


def seasonal_naive_forecast(
    transactions: pd.DataFrame, forecast_dates: list[date], window_days: int = 7
) -> list[BaselineForecast]:
    """Demand on `d` ~= average demand across the (d - 365 +/- window_days)
    window last year. Falls back to moving_average if there isn't a full
    year of history to draw the comparison window from."""
    if transactions.empty:
        return moving_average_forecast(transactions, forecast_dates)

    history_start = pd.to_datetime(transactions["transaction_date"]).min().date()
    history_end = pd.to_datetime(transactions["transaction_date"]).max().date()
    daily = _daily_series(transactions, history_start, history_end)

    results = []
    for d in forecast_dates:
        last_year_center = d - timedelta(days=365)
        if last_year_center - timedelta(days=window_days) < history_start:
            # Not enough history for a same-period-last-year comparison
            results.extend(moving_average_forecast(transactions, [d]))
            continue

        window = daily.loc[
            pd.Timestamp(last_year_center - timedelta(days=window_days)) : pd.Timestamp(
                last_year_center + timedelta(days=window_days)
            )
        ]
        q50 = float(window.mean())
        resid_std = float(window.std(ddof=0)) if len(window) > 1 else q50 * 0.3
        results.append(
            BaselineForecast(
                forecast_date=d,
                method="baseline_seasonal_naive",
                q10=max(0.0, q50 - 1.2816 * resid_std),
                q50=q50,
                q90=q50 + 1.2816 * resid_std,
            )
        )
    return results


def moving_average_forecast(
    transactions: pd.DataFrame, forecast_dates: list[date], window_days: int = 28
) -> list[BaselineForecast]:
    """Trailing N-day average as of the day before each forecast date.
    Used directly for short/sparse histories, and as the fallback inside
    seasonal_naive_forecast when there's no full year to compare against."""
    if transactions.empty:
        return [
            BaselineForecast(forecast_date=d, method="baseline_moving_average", q10=0.0, q50=0.0, q90=0.0)
            for d in forecast_dates
        ]

    history_start = pd.to_datetime(transactions["transaction_date"]).min().date()
    results = []
    for d in forecast_dates:
        window_start = max(history_start, d - timedelta(days=window_days))
        window_end = d - timedelta(days=1)
        if window_end < window_start:
            results.append(BaselineForecast(d, "baseline_moving_average", 0.0, 0.0, 0.0))
            continue
        daily = _daily_series(transactions, window_start, window_end)
        q50 = float(daily.mean())
        resid_std = float(daily.std(ddof=0)) if len(daily) > 1 else q50 * 0.3
        results.append(
            BaselineForecast(
                forecast_date=d,
                method="baseline_moving_average",
                q10=max(0.0, q50 - 1.2816 * resid_std),
                q50=q50,
                q90=q50 + 1.2816 * resid_std,
            )
        )
    return results


def backtest_mae(
    transactions: pd.DataFrame, method: str, test_start: date, test_end: date
) -> float | None:
    """FR-070/071: mean absolute error of a baseline method against actuals
    over a held-out window, used both to report accuracy (FR-074) and to
    decide which baseline wins the FR-053 fallback comparison."""
    actuals = _daily_series(transactions, test_start, test_end)
    test_dates = [d.date() for d in pd.date_range(test_start, test_end, freq="D")]

    train = transactions[pd.to_datetime(transactions["transaction_date"]).dt.date < test_start]
    if train.empty:
        return None

    forecast_fn = seasonal_naive_forecast if method == "baseline_seasonal_naive" else moving_average_forecast
    forecasts = forecast_fn(train, test_dates)

    errors = [abs(f.q50 - actuals.loc[pd.Timestamp(f.forecast_date)]) for f in forecasts]
    return float(np.mean(errors))


def best_baseline_method(transactions: pd.DataFrame, test_start: date, test_end: date) -> str:
    """FR-053's core rule, applied to the two baselines for now: whichever
    backtests better wins. The ML model (build step 4) gets the same
    treatment -- it only replaces a baseline for a series where it actually
    beats this comparison, never by default."""
    mae_seasonal = backtest_mae(transactions, "baseline_seasonal_naive", test_start, test_end)
    mae_moving_avg = backtest_mae(transactions, "baseline_moving_average", test_start, test_end)

    if mae_seasonal is None and mae_moving_avg is None:
        return "baseline_moving_average"  # nothing to compare; moving average degrades more gracefully on no data
    if mae_seasonal is None:
        return "baseline_moving_average"
    if mae_moving_avg is None:
        return "baseline_seasonal_naive"
    return "baseline_seasonal_naive" if mae_seasonal <= mae_moving_avg else "baseline_moving_average"
