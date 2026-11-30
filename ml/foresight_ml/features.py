"""
Feature engineering for the direct multi-horizon model.

A training example is (series s, origin o, horizon h): "standing at the end
of day o, how much will s sell on day o + h?" Every feature is computed from
data on or before o -- never after -- so training examples look exactly like
the real forecasting situation and the backtest can't leak the future.
tests/test_features.py enforces that.

Volume differs by orders of magnitude between SKUs, and one model is trained
across all of them, so demand features and the target are divided by a
per-series scale (mean daily demand over the year before the origin). The
model learns shapes and ratios; predictions are multiplied back by the scale.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from .calendar import FOURIER_ORDER, Calendar
from .panel import Panel
from .weather import WeatherFeatures

FEATURES = [
    "horizon",
    # recent level and shape, relative to the series scale
    "lvl_7",
    "lvl_28",
    "lvl_91",
    "sd_28",
    "nonzero_91",
    "trend_28_91",
    "dow_ratio",
    # same period last year
    "ly_target",
    "ly_target_adj",
    "yoy",
    # target-date calendar (FR-055 Fourier seasonality, holidays)
    "dow",
    "month",
    *[f"fourier_{f}{k}" for k in range(1, FOURIER_ORDER + 1) for f in ("sin", "cos")],
    "is_holiday",
    "near_holiday",
    # target-date climate normals (FR-056/057)
    "temp_normal",
    "temp_dev",
    "precip_normal",
    # identity
    "age_days",
    "product_code",
    "location_code",
    "category_code",
]
CATEGORICAL = ["product_code", "location_code", "category_code", "dow", "month"]


@dataclass
class FeatureContext:
    panel: Panel
    calendar: Calendar  # must extend >= horizon days past the panel's end
    weather: WeatherFeatures
    product_code: np.ndarray  # (S,) int codes
    location_code: np.ndarray
    category_code: np.ndarray


def make_context(panel: Panel, calendar: Calendar, weather: WeatherFeatures) -> FeatureContext:
    codes = {
        col: pd.factorize(panel.series[col].fillna("unknown"), sort=True)[0]
        for col in ("product_id", "location_id", "category")
    }
    return FeatureContext(
        panel=panel,
        calendar=calendar,
        weather=weather,
        product_code=codes["product_id"],
        location_code=codes["location_id"],
        category_code=codes["category"],
    )


@dataclass
class OriginBlock:
    X: np.ndarray  # (S * H, n_features) float32
    y: np.ndarray | None  # scaled target, or None when not requested
    scale: np.ndarray  # (S * H,) per-row series scale
    usable: np.ndarray  # (S * H,) bool: series has enough history at this origin
    series_idx: np.ndarray
    horizon: np.ndarray


def origin_block(ctx: FeatureContext, origin: int, horizons: np.ndarray, min_history: int, with_target: bool) -> OriginBlock:
    panel, cal, wx = ctx.panel, ctx.calendar, ctx.weather
    S = panel.n_series
    o = np.array([[origin]])
    h = np.asarray(horizons)[None, :]
    t = origin + h  # (1, H) target day indices

    def ws(a, b, strict=False):
        return panel.window_stats(a, b, strict=strict)

    m364, _, _, _ = ws(o - 363, o)
    scale = m364  # (S, 1)
    usable = (panel.start_idx[:, None] <= origin - min_history + 1) & (np.nan_to_num(scale) > 0)
    safe_scale = np.where(usable, scale, 1.0)

    m7, _, _, _ = ws(o - 6, o)
    m28, sd28, _, _ = ws(o - 27, o)
    m91, _, _, nz91 = ws(o - 90, o)

    with np.errstate(invalid="ignore", divide="ignore"):
        lvl_7, lvl_28, lvl_91 = m7 / safe_scale, m28 / safe_scale, m91 / safe_scale
        sd_28 = sd28 / safe_scale
        trend = m28 / m91

        # Weekday profile over the last 13 weeks: how this weekday compares to average.
        idx = origin - np.arange(91)
        idx = idx[idx >= 0]
        vals = panel.y[:, idx]
        dows = cal.dow[idx]
        prof = np.full((S, 7), np.nan)
        for w in range(7):
            cols = vals[:, dows == w]
            if cols.shape[1]:
                cnt = np.sum(~np.isnan(cols), axis=1)
                prof[:, w] = np.where(cnt > 0, np.nansum(cols, axis=1) / np.maximum(cnt, 1), np.nan)
        dow_t = cal.dow[t[0]]
        dow_ratio = prof[:, dow_t] / m91

        # Same week last year around the target (364 = same weekday), and the
        # year-over-year level change around the origin to scale it by.
        ly_t, _, _, _ = ws(t - 364 - 3, np.minimum(t - 364 + 3, o), strict=True)
        ly_level, _, _, _ = ws(o - 364 - 27, o - 364, strict=True)
        yoy = m28 / ly_level
        ly_target = ly_t / safe_scale
        ly_target_adj = ly_target * np.where(np.isfinite(yoy), yoy, np.nan)

    H = h.shape[1]
    full = (S, H)

    def b(x):
        return np.broadcast_to(x, full).astype(np.float32)

    tt = t[0]
    doy_t = cal.doy[tt]
    cols = {
        "horizon": b(h),
        "lvl_7": b(lvl_7),
        "lvl_28": b(lvl_28),
        "lvl_91": b(lvl_91),
        "sd_28": b(sd_28),
        "nonzero_91": b(nz91),
        "trend_28_91": b(trend),
        "dow_ratio": b(dow_ratio),
        "ly_target": b(ly_target),
        "ly_target_adj": b(ly_target_adj),
        "yoy": b(yoy),
        "dow": b(dow_t[None, :]),
        "month": b(cal.month[tt][None, :]),
        "is_holiday": b(cal.is_holiday[tt][None, :]),
        "near_holiday": b(cal.near_holiday[tt][None, :]),
        "temp_normal": b(wx.temp_mean[:, doy_t]),
        "temp_dev": b(wx.temp_dev[:, doy_t]),
        "precip_normal": b(wx.precip[:, doy_t]),
        "age_days": b(np.minimum(origin - panel.start_idx, 1500)[:, None]),
        "product_code": b(ctx.product_code[:, None]),
        "location_code": b(ctx.location_code[:, None]),
        "category_code": b(ctx.category_code[:, None]),
    }
    for j in range(2 * FOURIER_ORDER):
        f, k = ("sin", "cos")[j % 2], j // 2 + 1
        cols[f"fourier_{f}{k}"] = b(cal.fourier[tt, j][None, :])

    X = np.stack([cols[name] for name in FEATURES], axis=-1).reshape(S * H, len(FEATURES))

    y = None
    if with_target:
        in_range = tt <= panel.end_idx
        target = np.full(full, np.nan)
        target[:, in_range] = panel.y[:, tt[in_range]]
        y = (target / safe_scale).reshape(-1)

    return OriginBlock(
        X=X,
        y=y,
        scale=np.broadcast_to(safe_scale, full).reshape(-1),
        usable=np.broadcast_to(usable, full).reshape(-1),
        series_idx=np.broadcast_to(np.arange(S)[:, None], full).reshape(-1),
        horizon=np.broadcast_to(h, full).reshape(-1),
    )


def training_set(ctx: FeatureContext, train_end: int, max_horizon: int, step: int, min_history: int, max_rows: int, seed: int):
    """All training examples whose target day is <= train_end.

    Origins run backwards from the last possible one in `step`-day strides (so
    the most recent behaviour is always represented). If the full set would
    exceed max_rows, each origin gets a random subset of horizons instead of
    all of them.
    """
    panel = ctx.panel
    rng = np.random.default_rng(seed)
    first_origin = int(panel.start_idx.min()) + min_history - 1
    origins = np.arange(train_end - 1, first_origin - 1, -step)
    if len(origins) == 0:
        return None

    full_rows = len(origins) * panel.n_series * max_horizon
    per_origin = max_horizon if full_rows <= max_rows else max(8, max_rows // (len(origins) * panel.n_series))

    Xs, ys, os_ = [], [], []
    for o in origins:
        horizons = np.arange(1, min(max_horizon, train_end - o) + 1)
        if per_origin < len(horizons):
            horizons = np.sort(rng.choice(horizons, size=per_origin, replace=False))
        blk = origin_block(ctx, int(o), horizons, min_history, with_target=True)
        keep = blk.usable & ~np.isnan(blk.y)
        if keep.any():
            Xs.append(blk.X[keep])
            ys.append(blk.y[keep])
            os_.append(np.full(int(keep.sum()), o))
    if not Xs:
        return None
    return np.concatenate(Xs), np.concatenate(ys), np.concatenate(os_)
