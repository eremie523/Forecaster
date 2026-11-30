"""
The sales history as a dense panel: one row per product-location series, one
column per day, zero-filled on days with no sale (so gaps -- including
stockouts -- are visible) and NaN before a series' first sale (days before a
product existed aren't zero demand, they're no data).

Cumulative sums over the panel make any window's mean / std / non-zero share
O(1), which is what keeps feature generation fast when it's evaluated for
every series x origin x horizon.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd


@dataclass
class Panel:
    dates: pd.DatetimeIndex  # daily, first sale of any series .. history end
    y: np.ndarray  # (S, T) float64, NaN before each series' first sale
    start_idx: np.ndarray  # (S,) index of each series' first sale
    series: pd.DataFrame  # S rows: product_id, location_id, sku, category, location_code, lat, lon

    cs: np.ndarray = field(init=False, repr=False)  # (S, T+1) cumulative sum
    cs2: np.ndarray = field(init=False, repr=False)  # cumulative sum of squares
    cnz: np.ndarray = field(init=False, repr=False)  # cumulative count of days with a sale

    def __post_init__(self) -> None:
        filled = np.nan_to_num(self.y, nan=0.0)
        zeros = np.zeros((self.n_series, 1))
        self.cs = np.hstack([zeros, np.cumsum(filled, axis=1)])
        self.cs2 = np.hstack([zeros, np.cumsum(filled**2, axis=1)])
        self.cnz = np.hstack([zeros, np.cumsum(filled > 0, axis=1)])

    @property
    def n_series(self) -> int:
        return self.y.shape[0]

    @property
    def n_days(self) -> int:
        return self.y.shape[1]

    @property
    def end_idx(self) -> int:
        return self.n_days - 1

    def index_of(self, d: pd.Timestamp | str) -> int:
        return int((pd.Timestamp(d) - self.dates[0]).days)

    def window_stats(self, a: np.ndarray, b: np.ndarray, strict: bool = False):
        """Mean, population std, day count and non-zero share of y over the
        inclusive day-index window [a, b], per series.

        `a` and `b` must be 2-D and broadcast against (S, 1) -- pass per-series
        values as column vectors and per-horizon values as row vectors. Windows
        are clipped to each series' observed range; a window with no observed
        days yields NaN. With strict=True, a window that starts before the
        series' first sale is NaN too (e.g. "same week last year" for a product
        that didn't exist last year).
        """
        S, T = self.y.shape
        shape = np.broadcast_shapes(np.shape(a), np.shape(b), (S, 1))
        a = np.broadcast_to(a, shape)
        b = np.broadcast_to(b, shape)
        start = self.start_idx[:, None]

        a_c = np.maximum(a, start)
        b_c = np.minimum(b, T - 1)
        valid = b_c >= a_c
        if strict:
            valid &= a >= start

        lo = np.clip(a_c, 0, T)
        hi = np.clip(b_c + 1, 0, T)
        rows = np.arange(S)[:, None]
        n = np.where(valid, hi - lo, 0)

        with np.errstate(invalid="ignore", divide="ignore"):
            s1 = self.cs[rows, hi] - self.cs[rows, lo]
            s2 = self.cs2[rows, hi] - self.cs2[rows, lo]
            nz = self.cnz[rows, hi] - self.cnz[rows, lo]
            mean = s1 / n
            var = np.maximum(s2 / n - mean**2, 0.0)
            std = np.sqrt(var)
            nz_share = nz / n

        nan = np.nan
        return (
            np.where(valid, mean, nan),
            np.where(valid, std, nan),
            n,
            np.where(valid, nz_share, nan),
        )


def build_panel(sales: pd.DataFrame, series_meta: pd.DataFrame) -> Panel:
    """
    sales:        product_id, location_id, date (datetime64), qty -- already
                  aggregated or not; quantities on the same day are summed.
    series_meta:  one row per (product_id, location_id) with sku, category,
                  location_code, lat, lon. Series with no sales are dropped --
                  there's nothing to forecast from.
    """
    if sales.empty:
        raise ValueError("No sales history to build a panel from")

    sales = sales.copy()
    sales["date"] = pd.to_datetime(sales["date"]).dt.normalize()
    daily = sales.groupby(["product_id", "location_id", "date"], as_index=False)["qty"].sum()

    start, end = daily["date"].min(), daily["date"].max()
    dates = pd.date_range(start, end, freq="D")

    keys = daily[["product_id", "location_id"]].drop_duplicates().sort_values(["product_id", "location_id"])
    series = keys.merge(series_meta, on=["product_id", "location_id"], how="left").reset_index(drop=True)
    key_to_row = {(p, l): i for i, (p, l) in enumerate(zip(series["product_id"], series["location_id"]))}

    S, T = len(series), len(dates)
    y = np.zeros((S, T))
    rows = np.array([key_to_row[(p, l)] for p, l in zip(daily["product_id"], daily["location_id"])])
    cols = ((daily["date"] - start).dt.days).to_numpy()
    y[rows, cols] = daily["qty"].to_numpy(dtype=float)

    # First sale per series; everything before it is "no data", not zero demand.
    first = np.full(S, T, dtype=int)
    np.minimum.at(first, rows, cols)
    y[np.arange(T)[None, :] < first[:, None]] = np.nan

    return Panel(dates=dates, y=y, start_idx=first, series=series)
