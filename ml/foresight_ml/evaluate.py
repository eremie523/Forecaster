"""
Offline evaluation: run the full pipeline (backtest -> champion selection ->
final forecast) on a folder of CSVs and print the accuracy report. No
database needed -- this is the loop for working on the model itself.

    python -m foresight_ml.evaluate ../data/synthetic
    python -m foresight_ml.evaluate ../data/synthetic --no-weather
"""

from __future__ import annotations

import argparse
import json
import logging

import pandas as pd

from .config import ForecastConfig
from .inputs import build_context, load_csv_dir
from .pipeline import run


def _pct(x):
    return "   -  " if x is None or pd.isna(x) else f"{100 * x:5.1f}%"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("data_dir")
    ap.add_argument("--no-weather", action="store_true")
    ap.add_argument("--horizon", type=int, default=180)
    ap.add_argument("--json", action="store_true", help="print metrics as JSON only")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

    cfg = ForecastConfig(horizon_days=args.horizon, use_weather=not args.no_weather)
    data = load_csv_dir(args.data_dir)
    ctx, _ = build_context(data, cfg)
    result = run(ctx, cfg)
    m = result.metrics

    if args.json:
        print(json.dumps(m, indent=2))
        return

    print(f"\nHistory ends {result.history_end.date()}; forecasting {result.forecast_dates[0].date()} .. {result.forecast_dates[-1].date()}")
    print(f"Backtest: {m['folds']} folds x {m['eval_days']} days, {m['series']} series, {m['seconds']}s\n")
    print(f"{'method':28s} {'WAPE':>7s} {'bias':>7s} {'80% band coverage':>18s} {'chosen for':>11s}")
    for meth in m["wape"]:
        print(f"{meth:28s} {_pct(m['wape'][meth]):>7s} {_pct(m['bias_of_mean'][meth]):>7s} "
              f"{_pct(m['coverage_80'][meth]):>18s} {m['chosen_counts'][meth]:>8d} series")
    print(f"\nModel band: {_pct(m['model_coverage_before_calibration'])} coverage raw, "
          f"widened x{m['model_band_widen_factor']} to calibrate")
    print(f"\nPer-series champion, bias of mean   : {_pct(m['bias_selected'])}")
    print(f"Per-series champion, in-sample WAPE : {_pct(m['wape_selected_in_sample'])}")
    print(f"Per-series champion, holdout WAPE   : {_pct(m.get('wape_selected_holdout'))}   <- the honest number")
    if "improvement_vs_seasonal_naive_pct" in m:
        print(f"Improvement vs seasonal-naive        : {m['improvement_vs_seasonal_naive_pct']}%")

    ev = result.evaluations
    print("\nPer series:")
    print(f"{'product':16s} {'location':9s} {'champion':26s} {'WAPE':>7s} {'cover':>6s} {'flags'}")
    for _, r in ev.sort_values(["product_id", "location_id"]).iterrows():
        flags = ",".join(f for f, on in (("intermittent", r.intermittent), ("low-confidence", r.low_confidence)) if on)
        print(f"{r.product_id:16s} {r.location_id:9s} {r.chosen_method:26s} {_pct(r.wape_chosen):>7s} {_pct(r.coverage_80):>6s} {flags}")

    if result.feature_importance:
        top = list(result.feature_importance.items())[:10]
        print("\nTop features (q50 model, share of gain): " + ", ".join(f"{k} {v:.0%}" for k, v in top))


if __name__ == "__main__":
    main()
