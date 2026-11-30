"""
The full forecasting run for one tenant:

  1. Backtest (FR-070/071/073): for each of n_folds cut-off dates at the end
     of history, train the model on data up to the cut-off, forecast the next
     eval_days, and keep every method's forecasts next to what actually sold.
  2. Band calibration: quantile models are usually over-confident (their
     q10-q90 band holds fewer than 80% of outcomes). The backtest tells us by
     how much; the model's band is widened around q50 by the smallest factor
     that restores 80% coverage, and the same factor is applied to the final
     forecast. (Conformal-style calibration, multiplicative so it scales with
     each series' volume.)
  3. Champion selection (FR-053): per series, the model is used only if it
     beat the better baseline in the backtest. Otherwise the better baseline
     is used -- re-decided every run, for the life of the product.
  4. Final forecast: retrain on all history, forecast horizon_days ahead with
     each series' champion.

Reported accuracy comes in two flavours. "in_sample" picks each series'
champion and scores it on the same folds -- optimistic, because the choice
peeked at the answers. "holdout" picks champions on the older folds only and
scores them on the most recent fold, which is the honest number to quote.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from . import baselines, model as qmodel
from .config import METHOD_MODEL, METHOD_MOVING_AVG, METHOD_SEASONAL, METHODS, ForecastConfig
from .features import FeatureContext, origin_block, training_set

log = logging.getLogger(__name__)

TARGET_COVERAGE = 0.80
MAX_WIDEN = 3.0


@dataclass
class MethodForecast:
    q10: np.ndarray  # (S, H)
    q50: np.ndarray
    q90: np.ndarray
    mean: np.ndarray
    available: np.ndarray  # (S,) bool -- method produced a real forecast for this series

    def widened(self, k: float) -> "MethodForecast":
        """Band scaled by k around q50 (k=1 -> unchanged)."""
        return MethodForecast(
            np.maximum(0.0, self.q50 - k * (self.q50 - self.q10)),
            self.q50,
            self.q50 + k * (self.q90 - self.q50),
            self.mean,
            self.available,
        )


@dataclass
class RunResult:
    history_end: pd.Timestamp
    forecast_dates: pd.DatetimeIndex
    chosen_method: np.ndarray  # (S,) str
    q10: np.ndarray  # (S, H) champion forecasts
    q50: np.ndarray
    q90: np.ndarray
    mean: np.ndarray
    evaluations: pd.DataFrame  # one row per series
    metrics: dict
    feature_importance: dict[str, float] = field(default_factory=dict)


# --- forecasting from one origin ----------------------------------------------------


def _model_forecast(ctx: FeatureContext, m: qmodel.QuantileModel | None, origin: int, horizon: int, cfg: ForecastConfig) -> MethodForecast:
    S = ctx.panel.n_series
    if m is None:
        nan = np.full((S, horizon), np.nan)
        return MethodForecast(nan, nan.copy(), nan.copy(), nan.copy(), np.zeros(S, bool))
    blk = origin_block(ctx, origin, np.arange(1, horizon + 1), cfg.min_history_days, with_target=False)
    preds = np.full((S * horizon, 4), np.nan)
    if blk.usable.any():
        preds[blk.usable] = m.predict(blk.X[blk.usable]) * blk.scale[blk.usable, None]
    preds = preds.reshape(S, horizon, 4)
    available = blk.usable.reshape(S, horizon)[:, 0]
    return MethodForecast(preds[..., 0], preds[..., 1], preds[..., 2], preds[..., 3], available)


def _all_forecasts(ctx: FeatureContext, m, origin: int, horizon: int, cfg: ForecastConfig) -> dict[str, MethodForecast]:
    panel = ctx.panel
    has_data = panel.start_idx <= origin
    ma10, ma50, ma90 = baselines.moving_average(panel, origin, horizon)
    sn10, sn50, sn90, _ = baselines.seasonal_naive(panel, origin, horizon)
    # Baseline q50s are window means, so they double as the mean forecast.
    return {
        METHOD_MODEL: _model_forecast(ctx, m, origin, horizon, cfg),
        METHOD_SEASONAL: MethodForecast(sn10, sn50, sn90, sn50, has_data),
        METHOD_MOVING_AVG: MethodForecast(ma10, ma50, ma90, ma50, has_data),
    }


def _train(ctx: FeatureContext, train_end: int, cfg: ForecastConfig):
    data = training_set(
        ctx,
        train_end=train_end,
        max_horizon=cfg.horizon_days,
        step=cfg.origin_step_days,
        min_history=cfg.min_history_days,
        max_rows=cfg.max_train_rows,
        seed=cfg.seed,
    )
    if data is None or len(data[1]) < 500:
        log.info("not enough training rows for the model (train_end=%d); baselines only", train_end)
        return None
    X, y, origins = data
    t0 = time.perf_counter()
    m = qmodel.fit(X, y, origins, seed=cfg.seed)
    log.info("trained on %d rows in %.1fs", len(y), time.perf_counter() - t0)
    return m


# --- backtest -------------------------------------------------------------------------


@dataclass
class Backtest:
    actual: np.ndarray  # (F, S, E), NaN = not evaluable
    forecasts: list[dict[str, MethodForecast] | None]  # per fold


def run_backtest(ctx: FeatureContext, cfg: ForecastConfig) -> Backtest:
    panel = ctx.panel
    S, E = panel.n_series, cfg.eval_days
    actual = np.full((cfg.n_folds, S, E), np.nan)
    forecasts: list = []
    for k in range(cfg.n_folds):
        cutoff = panel.end_idx - (k + 1) * E  # fold 0 = most recent window
        if cutoff - int(panel.start_idx.min()) < cfg.min_history_days:
            log.info("fold %d skipped: cut-off too early in history", k)
            forecasts.append(None)
            continue
        m = _train(ctx, cutoff, cfg)
        forecasts.append(_all_forecasts(ctx, m, cutoff, E, cfg))
        y = panel.y[:, cutoff + 1 : cutoff + 1 + E]
        actual[k] = np.where((panel.start_idx <= cutoff)[:, None], y, np.nan)
    return Backtest(actual, forecasts)


def _scores(bt: Backtest, widen: float) -> dict[str, dict[str, np.ndarray]]:
    """Per method: abs_err (of q50), pinball, covered (in q10-q90), err_mean
    (signed error of the mean forecast) -- each (F, S, E), NaN where not evaluable."""
    F, S, E = bt.actual.shape
    out = {m: {k: np.full((F, S, E), np.nan) for k in ("abs_err", "pinball", "covered", "err_mean")} for m in METHODS}
    for k, fc in enumerate(bt.forecasts):
        if fc is None:
            continue
        y = bt.actual[k]
        for name, f in fc.items():
            if name == METHOD_MODEL:
                f = f.widened(widen)
            ok = f.available[:, None] & ~np.isnan(y)
            pin = sum(np.maximum(q * (y - p), (q - 1) * (y - p)) for q, p in ((0.1, f.q10), (0.5, f.q50), (0.9, f.q90))) / 3
            out[name]["abs_err"][k] = np.where(ok, np.abs(y - f.q50), np.nan)
            out[name]["pinball"][k] = np.where(ok, pin, np.nan)
            out[name]["covered"][k] = np.where(ok, ((y >= f.q10) & (y <= f.q90)).astype(float), np.nan)
            out[name]["err_mean"][k] = np.where(ok, f.mean - y, np.nan)
    return out


def _calibrate(bt: Backtest) -> float:
    """Smallest band multiplier giving the model >= 80% backtest coverage."""
    ys, lo, mid, hi = [], [], [], []
    for k, fc in enumerate(bt.forecasts):
        if fc is None:
            continue
        f = fc[METHOD_MODEL]
        ok = f.available[:, None] & ~np.isnan(bt.actual[k])
        ys.append(bt.actual[k][ok])
        lo.append(f.q10[ok])
        mid.append(f.q50[ok])
        hi.append(f.q90[ok])
    if not ys or sum(len(a) for a in ys) < 100:
        return 1.0
    y, q10, q50, q90 = (np.concatenate(a) for a in (ys, lo, mid, hi))
    for k in np.arange(1.0, MAX_WIDEN + 1e-9, 0.05):
        covered = (y >= np.maximum(0, q50 - k * (q50 - q10))) & (y <= q50 + k * (q90 - q50))
        if covered.mean() >= TARGET_COVERAGE:
            return float(round(k, 2))
    return MAX_WIDEN


# --- selection & metrics ----------------------------------------------------------------


def _series_mean(a: np.ndarray) -> np.ndarray:
    """(F, S, E) -> (S,) mean over folds and days, NaN when empty."""
    a = np.moveaxis(a, 1, 0).reshape(a.shape[1], -1)
    cnt = np.sum(~np.isnan(a), axis=1)
    with np.errstate(invalid="ignore"):
        return np.where(cnt > 0, np.nansum(a, axis=1) / np.maximum(cnt, 1), np.nan)


def _best_baseline(mae: dict[str, np.ndarray]) -> np.ndarray:
    seasonal_better = np.nan_to_num(mae[METHOD_SEASONAL], nan=np.inf) <= np.nan_to_num(mae[METHOD_MOVING_AVG], nan=np.inf)
    return np.where(seasonal_better, METHOD_SEASONAL, METHOD_MOVING_AVG)


def _choose(scores: dict, folds: slice) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """Per-series champion by q50 MAE over the given folds. The model has to
    beat the *better* baseline strictly; ties and missing values go to the baselines."""
    mae = {m: _series_mean(scores[m]["abs_err"][folds]) for m in METHODS}
    base = _best_baseline(mae)
    base_mae = np.where(base == METHOD_SEASONAL, mae[METHOD_SEASONAL], mae[METHOD_MOVING_AVG])
    model_wins = np.nan_to_num(mae[METHOD_MODEL], nan=np.inf) < np.nan_to_num(base_mae, nan=np.inf)
    chosen = np.where(model_wins, METHOD_MODEL, base)
    # Nothing evaluable at all -> moving average degrades most gracefully on thin data.
    nothing = np.all([np.isnan(mae[m]) for m in METHODS], axis=0)
    return np.where(nothing, METHOD_MOVING_AVG, chosen), mae


def _gather(scores: dict, chosen: np.ndarray, key: str, folds: slice) -> np.ndarray:
    """Scores of each series' chosen method: (F, S, E)."""
    stacked = np.stack([scores[m][key][folds] for m in METHODS])  # (M, F, S, E)
    idx = np.array([METHODS.index(c) for c in chosen])
    return stacked[idx, :, np.arange(len(chosen)), :].transpose(1, 0, 2)


def _ratio(num: np.ndarray, actual: np.ndarray, signed: bool = False) -> float | None:
    """WAPE (sum |err| / sum actual) or, with signed=True, bias (sum err / sum actual)."""
    mask = ~np.isnan(num) & ~np.isnan(actual)
    total = actual[mask].sum()
    if total <= 0:
        return None
    return float(num[mask].sum() / total) if signed else float(np.abs(num[mask]).sum() / total)


def _nanmean(a: np.ndarray) -> float | None:
    return float(np.nanmean(a)) if np.any(~np.isnan(a)) else None


# --- the run --------------------------------------------------------------------------


def run(ctx: FeatureContext, cfg: ForecastConfig) -> RunResult:
    panel = ctx.panel
    S, H = panel.n_series, cfg.horizon_days
    t0 = time.perf_counter()

    bt = run_backtest(ctx, cfg)
    widen = _calibrate(bt)
    raw_coverage = _nanmean(_scores(bt, 1.0)[METHOD_MODEL]["covered"])
    scores = _scores(bt, widen)
    actual = bt.actual

    chosen, mae = _choose(scores, slice(None))
    holdout = {}
    if cfg.n_folds >= 2:
        chosen_old, _ = _choose(scores, slice(1, None))
        holdout["wape_selected_holdout"] = _ratio(_gather(scores, chosen_old, "abs_err", slice(0, 1)), actual[0:1])

    final_model = _train(ctx, panel.end_idx, cfg)
    fc = _all_forecasts(ctx, final_model, panel.end_idx, H, cfg)
    fc[METHOD_MODEL] = fc[METHOD_MODEL].widened(widen)
    # A series can win with the model in the backtest yet be unusable for it at
    # the final origin (e.g. a year of zero sales) -- use its best baseline then.
    chosen = np.where((chosen == METHOD_MODEL) & ~fc[METHOD_MODEL].available, _best_baseline(mae), chosen)

    out = {}
    for key in ("q10", "q50", "q90", "mean"):
        arr = np.zeros((S, H))
        for name in METHODS:
            mask = chosen == name
            arr[mask] = getattr(fc[name], key)[mask]
        out[key] = np.nan_to_num(arr, nan=0.0)

    # --- per-series evaluation rows ---
    ae_chosen = _gather(scores, chosen, "abs_err", slice(None))
    covered = _gather(scores, chosen, "covered", slice(None))
    end = panel.end_idx
    _, _, _, nz365 = panel.window_stats(np.array([[end - 364]]), np.array([[end]]))
    nz365 = np.nan_to_num(nz365[:, 0], nan=0.0)
    history_days = end - panel.start_idx + 1
    eval_points = np.sum(~np.isnan(ae_chosen), axis=(0, 2))
    actual_total = np.nansum(actual, axis=(0, 2))
    with np.errstate(invalid="ignore", divide="ignore"):
        wape_chosen = np.where(actual_total > 0, np.nansum(ae_chosen, axis=(0, 2)) / actual_total, np.nan)
    coverage = _series_mean(covered)
    intermittent = nz365 < cfg.intermittent_threshold
    low_conf = intermittent | (history_days < 365) | (eval_points < 28) | (np.nan_to_num(wape_chosen, nan=1.0) > 0.6)

    evaluations = pd.DataFrame(
        {
            "product_id": panel.series["product_id"],
            "location_id": panel.series["location_id"],
            "chosen_method": chosen,
            "mae_model": mae[METHOD_MODEL],
            "mae_seasonal": mae[METHOD_SEASONAL],
            "mae_moving_avg": mae[METHOD_MOVING_AVG],
            "actual_total": actual_total,
            "eval_points": eval_points.astype(int),
            "coverage_80": coverage,
            "history_days": history_days.astype(int),
            "nonzero_share": nz365,
            "intermittent": intermittent,
            "low_confidence": low_conf,
            "wape_chosen": wape_chosen,
        }
    )

    # --- run-level summary (FR-073/074) ---
    metrics = {
        "series": int(S),
        "eval_days": cfg.eval_days,
        "folds": cfg.n_folds,
        "chosen_counts": {m: int((chosen == m).sum()) for m in METHODS},
        "wape": {m: _ratio(scores[m]["abs_err"], actual) for m in METHODS},
        "bias_of_mean": {m: _ratio(scores[m]["err_mean"], actual, signed=True) for m in METHODS},
        "coverage_80": {m: _nanmean(scores[m]["covered"]) for m in METHODS},
        "pinball": {m: _nanmean(scores[m]["pinball"]) for m in METHODS},
        "model_band_widen_factor": widen,
        "model_coverage_before_calibration": raw_coverage,
        "wape_selected_in_sample": _ratio(ae_chosen, actual),
        "bias_selected": _ratio(_gather(scores, chosen, "err_mean", slice(None)), actual, signed=True),
        **holdout,
        "low_confidence_series": int(low_conf.sum()),
        "intermittent_series": int(intermittent.sum()),
        "seconds": round(time.perf_counter() - t0, 1),
    }
    base = metrics["wape"][METHOD_SEASONAL]
    headline = metrics.get("wape_selected_holdout") or metrics["wape_selected_in_sample"]
    if base and headline is not None:
        # FR-073: the pitch number -- error reduction vs seasonal-naive.
        metrics["improvement_vs_seasonal_naive_pct"] = round(100 * (base - headline) / base, 1)

    history_end = panel.dates[-1]
    return RunResult(
        history_end=history_end,
        forecast_dates=pd.date_range(history_end + pd.Timedelta(days=1), periods=H, freq="D"),
        chosen_method=chosen,
        q10=out["q10"],
        q50=out["q50"],
        q90=out["q90"],
        mean=out["mean"],
        evaluations=evaluations,
        metrics=metrics,
        feature_importance=final_model.feature_importance() if final_model else {},
    )
