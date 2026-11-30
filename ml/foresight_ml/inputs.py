"""Assembling a pipeline's inputs, from either the database or a folder of CSVs."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import pandas as pd

from .calendar import build_calendar
from .config import ForecastConfig
from .features import FeatureContext, make_context
from .panel import build_panel
from .weather import WeatherFeatures, fetch_missing, grid_key, series_weather


@dataclass
class TenantData:
    sales: pd.DataFrame  # product_id, location_id, date, qty
    products: pd.DataFrame  # product_id, sku, category
    locations: pd.DataFrame  # location_id, location_code, lat, lon
    country: str = "NG"


def build_context(data: TenantData, cfg: ForecastConfig, normals_cache: dict | None = None) -> tuple[FeatureContext, dict]:
    """Returns the feature context and any weather normals newly fetched (for the caller to cache)."""
    meta = (
        data.sales[["product_id", "location_id"]]
        .drop_duplicates()
        .merge(data.products, on="product_id", how="left")
        .merge(data.locations, on="location_id", how="left")
    )
    panel = build_panel(data.sales, meta)
    calendar = build_calendar(panel.dates[0], panel.n_days + cfg.horizon_days + 1, data.country)

    fetched: dict = {}
    if cfg.use_weather:
        cache = dict(normals_cache or {})
        keys = {grid_key(float(a), float(b)) for a, b in zip(panel.series["lat"], panel.series["lon"]) if pd.notna(a) and pd.notna(b)}
        fetched = fetch_missing(keys, cache)
        cache.update(fetched)
        weather = series_weather(panel.series, cache)
    else:
        weather = WeatherFeatures.empty(panel.n_series)

    return make_context(panel, calendar, weather), fetched


def load_csv_dir(path: str | Path) -> TenantData:
    """The synthetic data layout (data/synthetic): sales_history.csv,
    products.csv, locations.csv. SKU / location code double as ids."""
    p = Path(path)
    sales = pd.read_csv(p / "sales_history.csv", parse_dates=["transaction_date"])
    sales = sales.rename(columns={"sku": "product_id", "location_code": "location_id", "transaction_date": "date", "qty_sold": "qty"})
    products = pd.read_csv(p / "products.csv")
    products = products.assign(product_id=products["sku"])[["product_id", "sku", "category"]]
    locations = pd.read_csv(p / "locations.csv")
    locations = locations.rename(columns={"latitude": "lat", "longitude": "lon"})
    locations = locations.assign(location_id=locations["location_code"])[["location_id", "location_code", "lat", "lon"]]
    return TenantData(sales=sales[["product_id", "location_id", "date", "qty"]], products=products, locations=locations)
