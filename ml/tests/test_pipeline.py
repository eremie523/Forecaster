import numpy as np

from foresight_ml.config import METHODS, ForecastConfig
from foresight_ml.pipeline import run

from conftest import context_for, synthetic_sales


def test_pipeline_end_to_end_on_small_synthetic_data():
    sales = synthetic_sales(n_days=800)
    cfg = ForecastConfig(horizon_days=60, eval_days=28, n_folds=2, use_weather=False, max_train_rows=40_000)
    ctx = context_for(sales, horizon=cfg.horizon_days)
    res = run(ctx, cfg)

    S, H = ctx.panel.n_series, cfg.horizon_days
    for arr in (res.q10, res.q50, res.q90, res.mean):
        assert arr.shape == (S, H)
        assert np.isfinite(arr).all() and (arr >= 0).all()
    assert (res.q10 <= res.q50 + 1e-9).all() and (res.q50 <= res.q90 + 1e-9).all()
    assert set(res.chosen_method) <= set(METHODS)
    assert len(res.forecast_dates) == H and res.forecast_dates[0] == res.history_end + np.timedelta64(1, "D")

    m = res.metrics
    assert m["series"] == S and sum(m["chosen_counts"].values()) == S
    assert 1.0 <= m["model_band_widen_factor"] <= 3.0
    # On a clean seasonal Poisson series the model should beat seasonal-naive.
    assert m["wape"]["lightgbm_quantile"] < m["wape"]["baseline_seasonal_naive"]

    ev = res.evaluations
    assert len(ev) == S and ev["chosen_method"].tolist() == list(res.chosen_method)


def test_champion_must_strictly_beat_the_better_baseline():
    from foresight_ml.pipeline import _choose

    nan = np.nan
    # 3 series; errors shaped (folds=1, S=3, E=2)
    scores = {
        "lightgbm_quantile": {"abs_err": np.array([[[1, 1], [5, 5], [nan, nan]]], float)},
        "baseline_seasonal_naive": {"abs_err": np.array([[[2, 2], [5, 5], [3, 3]]], float)},
        "baseline_moving_average": {"abs_err": np.array([[[3, 3], [4, 4], [2, 2]]], float)},
    }
    chosen, _ = _choose(scores, slice(None))
    assert list(chosen) == ["lightgbm_quantile", "baseline_moving_average", "baseline_moving_average"]
