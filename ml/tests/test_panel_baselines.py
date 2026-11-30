import numpy as np
import pandas as pd

from foresight_ml import baselines
from foresight_ml.panel import build_panel

from conftest import series_meta


def tiny_panel(rows):
    sales = pd.DataFrame(rows, columns=["product_id", "location_id", "date", "qty"])
    return build_panel(sales, series_meta(sales))


def test_panel_zero_fills_gaps_and_marks_pre_launch_as_missing():
    p = tiny_panel([
        ("A", "X", "2024-01-01", 4), ("A", "X", "2024-01-01", 2), ("A", "X", "2024-01-03", 6),
        ("B", "X", "2024-01-02", 1),
    ])
    a, b = (p.series.index[p.series["product_id"] == k][0] for k in ("A", "B"))
    np.testing.assert_array_equal(p.y[a], [6, 0, 6])  # same-day rows summed, gap zero-filled
    assert np.isnan(p.y[b, 0]) and p.y[b, 1] == 1  # B didn't exist on day 0
    assert list(p.start_idx[[a, b]]) == [0, 1]


def test_window_stats_clip_and_strict():
    p = tiny_panel([("A", "X", "2024-01-01", 6), ("A", "X", "2024-01-03", 6)])
    mean, sd, n, nz = p.window_stats(np.array([[-5]]), np.array([[2]]))
    assert n[0, 0] == 3 and mean[0, 0] == 4 and np.isclose(sd[0, 0], np.sqrt(8)) and np.isclose(nz[0, 0], 2 / 3)
    mean, *_ = p.window_stats(np.array([[-5]]), np.array([[2]]), strict=True)
    assert np.isnan(mean[0, 0])  # window starts before the first sale


def test_moving_average_matches_original_definition():
    # Original (pandas) version: trailing 28-day mean, population sd, q10/q90 = mean -/+ 1.2816 sd.
    p = tiny_panel([("A", "X", "2024-01-01", 4), ("A", "X", "2024-01-01", 2), ("A", "X", "2024-01-03", 6)])
    q10, q50, q90 = baselines.moving_average(p, origin=2, horizon=3)
    assert np.allclose(q50, 4)
    assert np.allclose(q90, 4 + 1.2816 * np.sqrt(8))
    assert np.allclose(q10, max(0, 4 - 1.2816 * np.sqrt(8)))


def test_moving_average_is_flat_across_horizon_not_decaying():
    # Regression test for the bug in the original: days past the end of history counted as zero sales.
    p = tiny_panel([("A", "X", d.strftime("%Y-%m-%d"), 3) for d in pd.date_range("2024-01-01", periods=60)])
    _, q50, _ = baselines.moving_average(p, origin=59, horizon=90)
    assert np.allclose(q50, 3.0)


def test_seasonal_naive_uses_last_year_and_falls_back_without_it():
    days = pd.date_range("2023-01-01", periods=400)
    p = tiny_panel([("A", "X", d.strftime("%Y-%m-%d"), 10 if d.month == 2 else 1) for d in days])
    origin = len(days) - 1  # 2024-02-04
    q10, q50, q90, fell_back = baselines.seasonal_naive(p, origin, horizon=20)
    assert not fell_back.any()
    # h=1 targets 2024-02-05: the window 2023-01-29..02-12 has 3 January days -> (12*10 + 3*1) / 15
    assert np.isclose(q50[0, 0], 8.2)
    # h=11 targets 2024-02-15: the window 2023-02-08..02-22 is all February
    assert np.isclose(q50[0, 10], 10)

    short = tiny_panel([("A", "X", d.strftime("%Y-%m-%d"), 2) for d in pd.date_range("2024-01-01", periods=100)])
    *_, fell_back = baselines.seasonal_naive(short, 99, horizon=5)
    assert fell_back.all()
