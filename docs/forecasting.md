# Forecasting & replenishment

How FORESIGHT turns sales history into "order N units by date D", what each
number means, and how to work on the model. FR/NFR IDs refer to the spec
(see `mvp-scope.md`).

## The two halves

| | Forecasting (`ml/`, Python) | Replenishment (`backend/`, TypeScript) |
|---|---|---|
| Question | How many units will sell per product, per location, per day, for the next 180 days? | Given that, current stock and the supplier lead time: what to order, how much, by when? |
| Method | LightGBM models trained per tenant, competing against two baselines | Periodic-review order-up-to policy with safety stock |
| Output | `forecasts` (q10 / q50 / q90 / mean per day), `series_evaluations`, run metrics | `recommendations` with a structured + plain-English explanation |

The model never decides what to order. It predicts demand and how uncertain
that demand is; deterministic, explainable arithmetic does the rest.

## Pipeline

```
 API "Run forecast" / nightly cron
        │  INSERT forecast_runs (status = pending)
        ▼
 ml worker ── claim_forecast_run('pending' → 'running')
        │  load the tenant's sales (RLS-scoped) → backtest → calibrate →
        │  choose champion per series → retrain on everything → forecast 180 days
        │  write forecasts + series_evaluations + metrics  (status = forecasted)
        ▼
 bun worker ── claim_forecast_run('forecasted' → 'recommending')
        │  latest stock per series + lead times + tenant settings → replenishment maths
        │  write recommendations (status = completed)
        ▼
 API: /recommendations, /alerts, /dashboard, /forecasts, export.csv
```

Postgres is the only link between the services. Runs are claimed with
`FOR UPDATE SKIP LOCKED` (exactly-once, safe with many workers) and a lease,
so a crashed worker's run is picked up again. Failures retry with backoff up
to 3 attempts (NFR-022), then the run is marked `failed` with the error.

Importing a stock snapshot re-runs replenishment against the latest forecast
immediately; stock changes daily, forecasts nightly.

## The model

**One global model per tenant, across all its product-location series** (the
approach that won the M5 retail forecasting competition). A thin-history SKU
borrows patterns from similar ones, and thousands of SKUs cost one model, not
thousands.

**Direct multi-horizon.** A training example is (series, origin day, horizon h):
"standing at the end of day *o*, how much sells on day *o + h*?" Every feature
is computed from data up to *o* only. `ml/tests/test_features.py` enforces
this by rewriting the future and checking no feature changes; if that test
fails, every accuracy number is fiction.

**Scale-free.** Demand features and the target are divided by the series' mean
daily demand over the year before the origin, so one model handles a 0.2/day
kayak and a 6/day hose. Predictions are multiplied back.

**Four LightGBM models**: quantile objective at 0.1 / 0.5 / 0.9 for the
uncertainty band, and Tweedie for expected (mean) demand. The mean model
matters: replenishment adds daily forecasts over the lead time, and only means
add up. A slow seller's median day is a zero-sale day, so summing medians
would never reorder it.

**Features** (`ml/foresight_ml/features.py`):

| Group | Features |
|---|---|
| Recent demand (÷ scale) | mean of last 7 / 28 / 91 days, 28-day sd, share of days with a sale, 28/91 trend, weekday profile |
| Last year | same week last year around the target, year-over-year level change, and the two combined |
| Calendar (FR-055) | day of week, month, Fourier terms of day-of-year (3 orders), public holidays for the tenant's country (incl. Eid dates for NG) |
| Weather (FR-056/057) | climate normals for the target day at the location: mean temperature, deviation from the location's annual mean, rainfall |
| Identity | product, location, category (categorical), series age, horizon |

**Weather** comes from Open-Meteo's free historical archive: 10 years of daily
data per location, averaged by day of year and smoothed, cached in
`weather_normals` per ~0.25° grid cell (shared across tenants; it's public
data). Locations without lat/long simply get no weather features. The 16-day
live weather-forecast blend (rest of FR-057) is deferred.

## Backtest, calibration, fallback

1. **Backtest (FR-070/071/073).** Three cut-off dates, 56 days apart, at the end
   of history. For each: train on data up to the cut-off, forecast the next 56
   days with the model and both baselines, score against actual sales. 56 days
   covers lead time + review period for typical suppliers: the part of the
   forecast replenishment acts on.
2. **Band calibration.** Quantile models are usually over-confident. The
   backtest measures by how much; the model's q10-q90 band is widened around
   q50 by the smallest factor that restores 80% coverage, and the final
   forecast gets the same factor.
3. **Champion per series (FR-053).** The model is used for a series only if
   it strictly beat the *better* baseline on that series. Otherwise the better
   baseline is used. Re-decided every run.
4. **Final forecast.** Retrain on all history, forecast 180 days.

### Reading the metrics

| Metric | Meaning |
|---|---|
| **WAPE** | Total absolute error ÷ total actual sales over the backtest. "Off by 17%." Lower is better. |
| **holdout WAPE** | Champions picked on the two older folds, scored on the newest one. **The honest number to quote.** The in-sample figure picks and scores on the same data, so it flatters. |
| **improvement vs seasonal-naive** | FR-073's pitch number: error reduction vs "same as last year". |
| **bias** | (Σ forecast − Σ actual) ÷ Σ actual, of the mean forecast. Negative means under-forecasting: that's the direction that causes stockouts. |
| **80% band coverage** | Share of actual days inside q10-q90. Should be about 80%. Much lower means the band is lying. |
| **low confidence** | Intermittent (sold on fewer than 20% of days in the last year), under a year of history, too few backtest points, or WAPE above 60%. Shown on each recommendation. |

Intermittent items show WAPE near 100% because their daily median is 0; that's
expected and not what drives their orders (the mean forecast does). Croston/SBA
routing for them (FR-054) is deferred; they're flagged instead.

## Replenishment maths

Periodic review, order-up-to (R, S) (`backend/src/services/replenishment.ts`):

```
P  = lead time L + review period R          (an order placed today must last until the next one lands)
D  = Σ daily mean forecast over P
σ  = √( Σ σ_day²  +  (D/P)² · (cv·L)² )     σ_day from the q10-q90 band, at least Poisson noise; cv = lead-time variability
SS = z(service level) · σ
S  = D + SS                                 order-up-to level
IP = on hand + on order
Q  = S − IP, rounded up to whole case packs (if positive)
stockout date = first day cumulative mean demand exceeds IP
order-by date = stockout date − L
```

Tenant settings (`/settings`): service level (default 95%), review period (7
days), default lead time (14 days, used when a product's supplier has none),
lead-time CV (0.25, one value for everyone until FR-082).

Simplifications to know about:

- Summing daily variances assumes days are independent. Real demand is often
  positively correlated (a hot week), so σ is somewhat understated. The
  backtest-calibrated band offsets part of this.
- On-order stock is assumed to arrive in time; there's no arrival date per
  purchase order yet.
- No MOQ / MOV / supplier grouping (FR-088/095 deferred).
- Stockout periods in history (FR-059-061 censoring) aren't corrected yet: a
  stockout looks like zero demand. The synthetic data has one on purpose.

## Working on the model

```bash
cd ml
python -m venv .venv && .venv/Scripts/activate     # or source .venv/bin/activate
pip install -r requirements-dev.txt
pytest                                             # incl. the leakage test
python -m foresight_ml.evaluate ../data/synthetic  # full accuracy report, no DB needed
python -m foresight_ml.evaluate ../data/synthetic --no-weather
```

Change something, re-run `evaluate`, compare the **holdout WAPE**, bias and
coverage. Bump `MODEL_VERSION` / `FEATURE_SET_VERSION` in `config.py` when you
change the model or features, so every stored forecast stays traceable (FR-064).

Inside Docker: `docker compose exec ml python -m foresight_ml.worker --once`
processes whatever is queued and exits.
