"""
FR-052/053 baselines, vectorized over every series at once and computed "as
of" a forecast origin -- the last day of history the forecaster is allowed to
see. Same methods as the original pandas implementation:

  seasonal_naive  -- mean demand in a +/-7 day window around the same date
                     last year; falls back to moving average when there isn't
                     a full year of history for that window.
  moving_average  -- mean of the trailing 28 days.

Both give q10/q50/q90 as mean -/+ 1.2816 sd of the window they averaged.

One deliberate fix over the original: the old moving average treated days
*after* the end of history as zero sales, so a forecast 60 days out averaged
mostly zeros and decayed to nothing. Here the window always ends at the
origin, so the moving average is flat across the horizon -- which is what a
moving-average forecast actually means.
"""

from __future__ import annotations

import numpy as np

from .panel import Panel

Z90 = 1.2816  # z-score of the 90th percentile; q10/q90 = mean -/+ Z90 * sd


def _band(mean: np.ndarray, sd: np.ndarray, n: np.ndarray):
    mean = np.nan_to_num(mean, nan=0.0)
    sd = np.where(n > 1, np.nan_to_num(sd, nan=0.0), mean * 0.3)
    return np.maximum(0.0, mean - Z90 * sd), mean, mean + Z90 * sd


def moving_average(panel: Panel, origin: int, horizon: int, window: int = 28):
    """(q10, q50, q90), each (S, horizon). Series with no data by the origin forecast 0."""
    o = np.array([[origin]])
    mean, sd, n, _ = panel.window_stats(o - window + 1, o)
    q10, q50, q90 = _band(mean, sd, n)
    shape = (panel.n_series, horizon)
    return tuple(np.broadcast_to(q, shape).copy() for q in (q10, q50, q90))


def seasonal_naive(panel: Panel, origin: int, horizon: int, window: int = 7, period: int = 365):
    """(q10, q50, q90, fell_back), each (S, horizon). `fell_back` marks cells
    where there was no full window last year and moving average was used."""
    t = origin + np.arange(1, horizon + 1)[None, :]
    center = t - period
    a = center - window
    b = np.minimum(center + window, origin)  # can't look past what the forecaster has seen
    mean, sd, n, _ = panel.window_stats(a, b, strict=True)
    available = ~np.isnan(mean)

    sq10, sq50, sq90 = _band(mean, sd, n)
    mq10, mq50, mq90 = moving_average(panel, origin, horizon)
    return (
        np.where(available, sq10, mq10),
        np.where(available, sq50, mq50),
        np.where(available, sq90, mq90),
        ~available,
    )
