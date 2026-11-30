import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from foresight_ml.calendar import build_calendar  # noqa: E402
from foresight_ml.features import make_context  # noqa: E402
from foresight_ml.panel import build_panel  # noqa: E402
from foresight_ml.weather import WeatherFeatures  # noqa: E402


def synthetic_sales(n_days=900, seed=0, series=(("P1", "L1"), ("P2", "L1"), ("P1", "L2")), start="2023-01-01"):
    """Seasonal + weekly + noise, with P2 starting late (a product launched mid-history)."""
    rng = np.random.default_rng(seed)
    rows = []
    dates = pd.date_range(start, periods=n_days, freq="D")
    for p, loc in series:
        offset = 200 if p == "P2" else 0
        base = 5.0 if p == "P1" else 2.0
        for i, d in enumerate(dates[offset:], start=offset):
            mean = base * (1 + 0.5 * np.sin(2 * np.pi * i / 365)) * (1.3 if d.day_of_week >= 5 else 1.0)
            q = rng.poisson(max(mean, 0.01))
            if q > 0:
                rows.append((p, loc, d, q))
    return pd.DataFrame(rows, columns=["product_id", "location_id", "date", "qty"])


def series_meta(sales):
    meta = sales[["product_id", "location_id"]].drop_duplicates().copy()
    meta["sku"] = meta["product_id"]
    meta["category"] = "cat"
    meta["location_code"] = meta["location_id"]
    meta["lat"] = np.nan
    meta["lon"] = np.nan
    return meta


def context_for(sales, horizon=60):
    panel = build_panel(sales, series_meta(sales))
    cal = build_calendar(panel.dates[0], panel.n_days + horizon + 1, "NG")
    return make_context(panel, cal, WeatherFeatures.empty(panel.n_series))


@pytest.fixture
def sales():
    return synthetic_sales()
