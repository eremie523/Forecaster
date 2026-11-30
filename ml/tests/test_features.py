"""
The leakage test. Every feature for a (series, origin, horizon) example must
be a function of data on or before the origin only. If anything peeks past
it, the model looks brilliant in the backtest and fails in production -- so
this test rewrites the future and checks that no feature notices.
"""

import numpy as np

from foresight_ml.features import FEATURES, origin_block, training_set

from conftest import context_for


def test_features_never_see_past_the_origin(sales):
    ctx = context_for(sales)
    origin = ctx.panel.end_idx - 100
    horizons = np.arange(1, 61)
    before = origin_block(ctx, origin, horizons, min_history=56, with_target=False)

    # Scramble everything after the origin (keeping NaN pre-launch cells as they are).
    future = ctx.panel.y[:, origin + 1 :]
    rng = np.random.default_rng(1)
    ctx.panel.y[:, origin + 1 :] = np.where(np.isnan(future), np.nan, rng.integers(0, 1000, future.shape))
    ctx.panel.__post_init__()  # rebuild cumulative sums
    after = origin_block(ctx, origin, horizons, min_history=56, with_target=False)

    np.testing.assert_array_equal(np.isnan(before.X), np.isnan(after.X))
    same = np.isclose(before.X, after.X, equal_nan=True)
    leaky = [FEATURES[j] for j in range(len(FEATURES)) if not same[:, j].all()]
    assert not leaky, f"features depend on data after the origin: {leaky}"


def test_training_targets_never_exceed_train_end(sales):
    ctx = context_for(sales, horizon=90)
    train_end = ctx.panel.end_idx - 50
    X, y, origins = training_set(ctx, train_end, max_horizon=90, step=7, min_history=56, max_rows=10**9, seed=0)
    target_day = origins + X[:, FEATURES.index("horizon")].astype(int)
    assert target_day.max() <= train_end
    assert origins.max() == train_end - 1  # most recent origin is always included


def test_row_cap_subsamples_horizons(sales):
    ctx = context_for(sales, horizon=90)
    full = training_set(ctx, ctx.panel.end_idx, 90, 7, 56, max_rows=10**9, seed=0)
    capped = training_set(ctx, ctx.panel.end_idx, 90, 7, 56, max_rows=5_000, seed=0)
    assert len(capped[1]) < len(full[1])
    assert len(capped[1]) <= 8_000  # cap is approximate: >= 8 horizons per origin


def test_series_without_enough_history_are_not_usable(sales):
    ctx = context_for(sales)
    p2 = int(np.flatnonzero(ctx.panel.series["product_id"] == "P2")[0])
    origin = int(ctx.panel.start_idx[p2]) + 10  # P2 is 10 days old here
    blk = origin_block(ctx, origin, np.arange(1, 5), min_history=56, with_target=False)
    usable = blk.usable.reshape(ctx.panel.n_series, -1)[:, 0]
    assert not usable[p2]
    assert usable[np.arange(ctx.panel.n_series) != p2].all()
