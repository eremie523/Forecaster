"""
FR-056/057 (MVP: climatological normals only -- the 16-day live forecast
blend is deferred). For each location, the average temperature and rainfall
for each day of the year over ~10 years, from Open-Meteo's free historical
archive (no API key).

Normals tell the model what a location's year *usually* looks like -- a
location-specific seasonal prior that Fourier terms alone can't give it when
two branches have different climates. Weather is never required: a location
without coordinates, or a failed fetch, just means NaN features, which
LightGBM handles natively.
"""

from __future__ import annotations

import json
import logging
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass

import numpy as np
import pandas as pd

log = logging.getLogger(__name__)

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
NORMALS_YEARS = (2015, 2024)
GRID = 0.25  # ERA5 grid resolution; also the cache key granularity
SMOOTH_DAYS = 15  # circular rolling window that irons out single-year noise

VARIABLES = {
    "temp_mean_c": "temperature_2m_mean",
    "temp_max_c": "temperature_2m_max",
    "temp_min_c": "temperature_2m_min",
    "precip_mm": "precipitation_sum",
}


def grid_key(lat: float, lon: float) -> tuple[float, float]:
    return round(round(lat / GRID) * GRID, 2), round(round(lon / GRID) * GRID, 2)


def fetch_normals(lat: float, lon: float, timeout: float = 30.0, retries: int = 2) -> pd.DataFrame:
    """Daily normals for one grid cell: columns day_of_year (1..366) + VARIABLES keys."""
    params = {
        "latitude": lat,
        "longitude": lon,
        "start_date": f"{NORMALS_YEARS[0]}-01-01",
        "end_date": f"{NORMALS_YEARS[1]}-12-31",
        "daily": ",".join(VARIABLES.values()),
        "timezone": "GMT",
    }
    url = f"{ARCHIVE_URL}?{urllib.parse.urlencode(params)}"
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "foresight-forecasting/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                payload = json.load(resp)
            break
        except Exception as e:  # noqa: BLE001 -- network errors of every flavour
            last_err = e
            time.sleep(2**attempt)
    else:
        raise RuntimeError(f"Open-Meteo fetch failed for ({lat}, {lon}): {last_err}")

    daily = pd.DataFrame(payload["daily"])
    daily["time"] = pd.to_datetime(daily["time"])
    daily["day_of_year"] = daily["time"].dt.day_of_year
    by_doy = daily.groupby("day_of_year")[list(VARIABLES.values())].mean()
    by_doy = by_doy.reindex(range(1, 367)).interpolate(limit_direction="both")

    # Circular smoothing: wrap the year so Dec 31 and Jan 1 are neighbours.
    pad = SMOOTH_DAYS // 2
    wrapped = pd.concat([by_doy.iloc[-pad:], by_doy, by_doy.iloc[:pad]])
    smooth = wrapped.rolling(SMOOTH_DAYS, center=True).mean().iloc[pad:-pad]

    out = smooth.rename(columns={v: k for k, v in VARIABLES.items()}).reset_index()
    return out


@dataclass
class WeatherFeatures:
    """Per-series normals by day of year: arrays of shape (S, 367), index = day_of_year."""

    temp_mean: np.ndarray
    temp_dev: np.ndarray  # normal minus the location's annual mean -> comparable across climates
    precip: np.ndarray

    @staticmethod
    def empty(n_series: int) -> "WeatherFeatures":
        nan = np.full((n_series, 367), np.nan)
        return WeatherFeatures(nan.copy(), nan.copy(), nan.copy())


def series_weather(series: pd.DataFrame, normals_by_key: dict[tuple[float, float], pd.DataFrame]) -> WeatherFeatures:
    """Expand per-grid-cell normals to per-series arrays."""
    wf = WeatherFeatures.empty(len(series))
    for i, (lat, lon) in enumerate(zip(series["lat"], series["lon"])):
        if pd.isna(lat) or pd.isna(lon):
            continue
        normals = normals_by_key.get(grid_key(float(lat), float(lon)))
        if normals is None:
            continue
        doy = normals["day_of_year"].to_numpy()
        temp = normals["temp_mean_c"].to_numpy()
        wf.temp_mean[i, doy] = temp
        wf.temp_dev[i, doy] = temp - np.nanmean(temp)
        wf.precip[i, doy] = normals["precip_mm"].to_numpy()
    return wf


def fetch_missing(keys: set[tuple[float, float]], cached: dict[tuple[float, float], pd.DataFrame]):
    """Fetch normals for grid cells not in `cached`. Failures are logged and
    skipped -- forecasting proceeds without weather for those locations."""
    fetched = {}
    for key in sorted(keys - set(cached)):
        try:
            fetched[key] = fetch_normals(*key)
            log.info("fetched weather normals for grid cell %s", key)
        except Exception as e:  # noqa: BLE001
            log.warning("weather normals unavailable for %s, continuing without: %s", key, e)
    return fetched
