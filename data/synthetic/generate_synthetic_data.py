"""
Generates a synthetic sales history + master data set to develop the
forecasting pipeline against (build steps 3-4) before a design partner's
real export is available.

Modelled on the PRD's target categories -- weather-driven seasonal demand
is the whole point of FORESIGHT, so this isn't random noise with a sine
wave on top: each SKU has a real seasonal profile driven by synthetic daily
temperature, plus trend, day-of-week effects, promo bumps, and noise. It
also includes the two hard cases the forecasting logic has to handle:

  - Two intermittent-demand SKUs (sells on <20% of days) -- FR-054's
    classification logic needs something to actually classify.
  - One deliberate 21-day stockout on a fast-moving SKU -- FR-059/060/061's
    censored-demand correction needs a real gap to detect, even though
    that correction itself is deferred past MVP; the *data* should still
    exercise the "demand fell off a cliff because of a stockout, not
    because of falling demand" distinction for whoever builds it next.

Output (in this directory):
  locations.csv, suppliers.csv, products.csv    -- master data
  sales_history.csv                              -- FR-020 import format
  stock_on_hand.csv                              -- FR-030 import format
"""

import csv
import math
import random
from dataclasses import dataclass
from datetime import date, timedelta

random.seed(42)

OUT_DIR = "."
START_DATE = date(2023, 1, 1)
END_DATE = date(2026, 8, 31)  # ~3.7 years, comfortably over the 24-month readiness bar
DAYS = (END_DATE - START_DATE).days + 1


@dataclass
class Location:
    id: str
    name: str
    latitude: float
    longitude: float
    climate: str  # "temperate" or "mild" -- shapes the synthetic weather curve


LOCATIONS = [
    Location("LOC-LAG", "Lagos Distribution Centre", 6.5244, 3.3792, "mild"),
    Location("LOC-ABJ", "Abuja Branch", 9.0765, 7.3986, "temperate"),
]

SUPPLIERS = [
    ("SUP-HVAC", "Northwind HVAC Supply", 21),
    ("SUP-GARD", "Greenline Garden Distributors", 14),
    ("SUP-HDW", "Ironclad Hardware Co", 10),
    ("SUP-SPRT", "Peak Sporting Goods", 18),
]


@dataclass
class ProductProfile:
    sku: str
    name: str
    category: str
    supplier_id: str
    unit_cost: float
    unit_price: float
    case_pack: int
    base_demand: float          # mean units/day at climatological-normal temp
    temp_sensitivity: float     # units/day per degree C deviation from a reference temp, signed
    reference_temp: float       # °C at which temperature effect is neutral
    weekly_amplitude: float     # 0-1, weekend vs weekday swing
    trend_per_year: float       # fractional YoY growth
    intermittent: bool = False  # sells on <20% of days
    noise_sd: float = 0.15      # relative noise


PRODUCTS: list[ProductProfile] = [
    ProductProfile("HVAC-HTR-001", "Patio Heater 2kW", "HVAC & Heating", "SUP-HVAC",
                    62.0, 129.0, 4, base_demand=3.2, temp_sensitivity=-0.55, reference_temp=18,
                    weekly_amplitude=0.25, trend_per_year=0.06),
    ProductProfile("HVAC-FAN-014", "Pedestal Fan 16in", "HVAC & Heating", "SUP-HVAC",
                    18.5, 39.99, 6, base_demand=4.0, temp_sensitivity=0.35, reference_temp=24,
                    weekly_amplitude=0.15, trend_per_year=0.03),
    ProductProfile("GARD-BBQ-022", "Charcoal BBQ Grill Medium", "Garden & Outdoor", "SUP-GARD",
                    41.0, 89.0, 3, base_demand=2.6, temp_sensitivity=0.28, reference_temp=22,
                    weekly_amplitude=0.55, trend_per_year=0.04),
    ProductProfile("GARD-HOSE-005", "Garden Hose 20m", "Garden & Outdoor", "SUP-GARD",
                    9.2, 21.99, 12, base_demand=5.5, temp_sensitivity=0.18, reference_temp=24,
                    weekly_amplitude=0.30, trend_per_year=0.02),
    ProductProfile("HDW-GEN-009", "Portable Generator 2.5kVA", "Hardware", "SUP-HDW",
                    145.0, 289.0, 1, base_demand=1.1, temp_sensitivity=0.05, reference_temp=25,
                    weekly_amplitude=0.10, trend_per_year=0.09, noise_sd=0.35),
    ProductProfile("HDW-TOOL-101", "Cordless Drill Kit", "Hardware", "SUP-HDW",
                    38.0, 79.0, 5, base_demand=3.4, temp_sensitivity=0.0, reference_temp=22,
                    weekly_amplitude=0.20, trend_per_year=0.05),
    ProductProfile("SPRT-TENT-003", "4-Person Camping Tent", "Sporting Goods", "SUP-SPRT",
                    55.0, 119.0, 2, base_demand=1.8, temp_sensitivity=0.22, reference_temp=23,
                    weekly_amplitude=0.60, trend_per_year=0.07),
    ProductProfile("SPRT-COOL-018", "40L Cooler Box", "Sporting Goods", "SUP-SPRT",
                    22.0, 49.99, 6, base_demand=2.9, temp_sensitivity=0.30, reference_temp=23,
                    weekly_amplitude=0.45, trend_per_year=0.03),
    # Intermittent series -- sells rarely, in small quantities
    ProductProfile("HDW-WELD-201", "Welding Machine 200A", "Hardware", "SUP-HDW",
                    210.0, 399.0, 1, base_demand=0.12, temp_sensitivity=0.0, reference_temp=22,
                    weekly_amplitude=0.05, trend_per_year=0.03, intermittent=True, noise_sd=0.5),
    ProductProfile("SPRT-KAYAK-777", "Single Kayak 3.2m", "Sporting Goods", "SUP-SPRT",
                    180.0, 349.0, 1, base_demand=0.09, temp_sensitivity=0.15, reference_temp=24,
                    weekly_amplitude=0.10, trend_per_year=0.05, intermittent=True, noise_sd=0.5),
]

# Deliberate stockout window on the fastest mover, mid-dataset, to exercise
# censored-demand detection later. Demand should look like it "fell off a
# cliff" here, not like genuine demand decline.
STOCKOUT_SKU = "GARD-HOSE-005"
STOCKOUT_START = date(2025, 5, 10)
STOCKOUT_END = date(2025, 5, 30)  # 21 days


def synthetic_daily_temp(d: date, climate: str) -> float:
    """A smooth annual temperature curve plus small daily noise.
    'mild' (coastal/tropical) has a shallow amplitude; 'temperate' a wider one.
    peak_day is the day-of-year of the warmest point (cosine peaks exactly at
    peak_day, unlike a sine with an offset phase, which peaks a quarter-period
    away from its "phase" parameter -- worth being explicit about after
    getting this backwards once)."""
    day_of_year = d.timetuple().tm_yday
    peak_day = 200  # ~July 19, Northern-hemisphere-style summer peak
    if climate == "mild":
        mean_temp, amplitude = 27.0, 3.0
    else:
        mean_temp, amplitude = 24.0, 7.0
    seasonal = amplitude * math.cos(2 * math.pi * (day_of_year - peak_day) / 365.25)
    return mean_temp + seasonal + random.gauss(0, 1.2)


def demand_for_day(product: ProductProfile, d: date, temp: float, days_since_start: int) -> int:
    if product.intermittent:
        # Poisson-ish: sells on a small fraction of days, small quantities when it does
        p_sale = product.base_demand  # base_demand IS the daily sale probability here
        if random.random() > p_sale:
            return 0
        return max(1, round(random.gauss(2.0, 1.0)))

    weekday = d.weekday()  # 0=Mon
    weekend_mult = 1 + product.weekly_amplitude * (1 if weekday >= 5 else -0.3)

    trend_mult = 1 + product.trend_per_year * (days_since_start / 365.25)

    temp_effect = product.temp_sensitivity * (temp - product.reference_temp)

    mean = max(0.05, (product.base_demand + temp_effect) * weekend_mult * trend_mult)

    # Occasional promo bump (~2% of days), ~1.8x demand
    if random.random() < 0.02:
        mean *= 1.8

    noisy = random.gauss(mean, mean * product.noise_sd)
    return max(0, round(noisy))


def write_locations():
    with open(f"{OUT_DIR}/locations.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["location_code", "name", "latitude", "longitude"])
        for loc in LOCATIONS:
            w.writerow([loc.id, loc.name, loc.latitude, loc.longitude])


def write_suppliers():
    with open(f"{OUT_DIR}/suppliers.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["supplier_code", "name", "lead_time_days"])
        for code, name, lead_time in SUPPLIERS:
            w.writerow([code, name, lead_time])


def write_products():
    with open(f"{OUT_DIR}/products.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["sku", "name", "category", "supplier_code", "unit_cost", "unit_price", "case_pack_size"])
        for p in PRODUCTS:
            w.writerow([p.sku, p.name, p.category, p.supplier_id, p.unit_cost, p.unit_price, p.case_pack])


def write_sales_history():
    rows_written = 0
    with open(f"{OUT_DIR}/sales_history.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["transaction_date", "sku", "location_code", "qty_sold"])

        # Precompute daily temps per location once
        temps: dict[str, dict[date, float]] = {}
        for loc in LOCATIONS:
            d = START_DATE
            temps[loc.id] = {}
            while d <= END_DATE:
                temps[loc.id][d] = synthetic_daily_temp(d, loc.climate)
                d += timedelta(days=1)

        for product in PRODUCTS:
            for loc in LOCATIONS:
                d = START_DATE
                days_since_start = 0
                while d <= END_DATE:
                    if product.sku == STOCKOUT_SKU and loc.id == LOCATIONS[0].id and STOCKOUT_START <= d <= STOCKOUT_END:
                        d += timedelta(days=1)
                        days_since_start += 1
                        continue  # zero sales during the stockout -- not written as a zero row, just absent, matching real POS export behaviour

                    qty = demand_for_day(product, d, temps[loc.id][d], days_since_start)
                    if qty > 0:
                        w.writerow([d.isoformat(), product.sku, loc.id, qty])
                        rows_written += 1
                    d += timedelta(days=1)
                    days_since_start += 1
    return rows_written


def write_stock_on_hand():
    with open(f"{OUT_DIR}/stock_on_hand.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["sku", "location_code", "on_hand", "on_order", "snapshot_date"])
        snapshot_date = END_DATE
        for product in PRODUCTS:
            for loc in LOCATIONS:
                # Rough on-hand: a few weeks of average demand, with some variance
                daily_avg = product.base_demand if not product.intermittent else product.base_demand * 2
                on_hand = max(0, round(daily_avg * random.uniform(10, 35)))
                on_order = round(on_hand * random.uniform(0, 0.4)) if random.random() < 0.3 else 0
                w.writerow([product.sku, loc.id, on_hand, on_order, snapshot_date.isoformat()])


if __name__ == "__main__":
    write_locations()
    write_suppliers()
    write_products()
    n_sales_rows = write_sales_history()
    write_stock_on_hand()

    print(f"Generated {len(LOCATIONS)} locations, {len(SUPPLIERS)} suppliers, {len(PRODUCTS)} products")
    print(f"Generated {n_sales_rows:,} sales transaction rows "
          f"({START_DATE.isoformat()} to {END_DATE.isoformat()}, {DAYS} days)")
    print(f"Stockout window: {STOCKOUT_SKU} at {LOCATIONS[0].id}, "
          f"{STOCKOUT_START.isoformat()} to {STOCKOUT_END.isoformat()}")
    print("Intermittent SKUs:", ", ".join(p.sku for p in PRODUCTS if p.intermittent))
