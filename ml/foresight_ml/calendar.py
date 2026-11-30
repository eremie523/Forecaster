"""
Calendar features for every date a forecast can target: day of week, Fourier
terms of day-of-year (FR-055) and public holidays for the tenant's country.

Indexed the same way as the panel (day 0 = panel.dates[0]) but extended
`horizon` days past the end of history, since targets lie in the future.
"""

from __future__ import annotations

from dataclasses import dataclass

import holidays
import numpy as np
import pandas as pd

FOURIER_ORDER = 3


@dataclass
class Calendar:
    dates: pd.DatetimeIndex
    dow: np.ndarray  # 0 = Monday
    doy: np.ndarray  # 1..366
    month: np.ndarray
    fourier: np.ndarray  # (len(dates), 2 * FOURIER_ORDER): sin1, cos1, sin2, cos2, ...
    is_holiday: np.ndarray  # 0/1
    near_holiday: np.ndarray  # 0/1: within 2 days of a holiday (pre-holiday shopping)


def build_calendar(start: pd.Timestamp, n_days: int, country: str = "NG") -> Calendar:
    dates = pd.date_range(start, periods=n_days, freq="D")
    doy = dates.day_of_year.to_numpy()

    phase = 2 * np.pi * (doy - 1) / 365.25
    fourier = np.column_stack(
        [f(k * phase) for k in range(1, FOURIER_ORDER + 1) for f in (np.sin, np.cos)]
    )

    try:
        hol = holidays.country_holidays(country, years=range(dates[0].year, dates[-1].year + 1))
        hol_days = pd.DatetimeIndex(sorted(pd.Timestamp(d) for d in hol.keys()))
    except NotImplementedError:  # country the library doesn't know -> no holiday features
        hol_days = pd.DatetimeIndex([])

    is_hol = dates.isin(hol_days).astype(np.int8)
    near = np.zeros(n_days, dtype=np.int8)
    for shift in (-2, -1, 1, 2):
        near |= np.roll(is_hol, shift)
    near &= 1 - is_hol

    return Calendar(
        dates=dates,
        dow=dates.day_of_week.to_numpy(),
        doy=doy,
        month=dates.month.to_numpy(),
        fourier=fourier,
        is_holiday=is_hol,
        near_holiday=near,
    )
