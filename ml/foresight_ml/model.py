"""
FR-050/051: global LightGBM models trained across every product-location
series of a tenant -- one per quantile (q10, q50, q90), plus one for expected
(mean) demand.

The mean model exists because replenishment adds daily forecasts up over a
lead time, and only means add up. For a slow seller the median day is a zero
day, so the sum of daily q50s says "you'll sell nothing", even when it sells
five a month. The Tweedie objective is the usual choice for that kind of
target: non-negative, lots of exact zeros, long right tail.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass

import lightgbm as lgb
import numpy as np
import pandas as pd

from .config import QUANTILES
from .features import CATEGORICAL, FEATURES

log = logging.getLogger(__name__)

BASE_PARAMS = {
    "objective": "quantile",
    "learning_rate": 0.08,
    "force_col_wise": True,  # ~40% faster per round on these shapes (measured)
    "num_leaves": 31,
    "min_data_in_leaf": 100,
    "feature_fraction": 0.85,
    "bagging_fraction": 0.8,
    "bagging_freq": 1,
    "lambda_l2": 1.0,
    "max_bin": 255,
    "verbose": -1,
    "num_threads": int(os.environ.get("ML_THREADS", "0")) or os.cpu_count() or 1,
}
MEAN_PARAMS = {"objective": "tweedie", "tweedie_variance_power": 1.3}
MAX_ROUNDS = 800
EARLY_STOPPING = 50
VALID_SHARE = 0.15  # most recent share of origins held out for early stopping


@dataclass
class QuantileModel:
    boosters: dict[float, lgb.Booster]
    mean_booster: lgb.Booster

    def predict(self, X: np.ndarray) -> np.ndarray:
        """(n, 4) predictions in scaled units: q10 <= q50 <= q90, mean; all >= 0."""
        df = _frame(X)
        quant = np.column_stack([self.boosters[q].predict(df) for q in QUANTILES])
        quant.sort(axis=1)  # independent quantile models can cross; sorting is the standard fix
        mean = self.mean_booster.predict(df)
        return np.maximum(np.column_stack([quant, mean]), 0.0)

    def feature_importance(self) -> dict[str, float]:
        """Gain importance of the median model, normalized to sum to 1."""
        booster = self.boosters[0.5]
        gain = booster.feature_importance(importance_type="gain")
        total = gain.sum() or 1.0
        return {f: float(g / total) for f, g in sorted(zip(FEATURES, gain), key=lambda x: -x[1])}


def _frame(X: np.ndarray) -> pd.DataFrame:
    df = pd.DataFrame(X, columns=FEATURES)
    for c in CATEGORICAL:
        df[c] = df[c].fillna(-1).astype("int32")
    return df


def fit(X: np.ndarray, y: np.ndarray, row_origin: np.ndarray, seed: int) -> QuantileModel:
    """Temporal early stopping: the most recent VALID_SHARE of origins is the
    validation set, so the stopping point is chosen on "future" data, the same
    way the model will be used."""
    origins = np.unique(row_origin)
    split = origins[int(len(origins) * (1 - VALID_SHARE))] if len(origins) >= 8 else origins.max() + 1
    is_valid = row_origin >= split

    df = _frame(X)
    train = lgb.Dataset(df[~is_valid], label=y[~is_valid], categorical_feature=CATEGORICAL, free_raw_data=False)
    valid = lgb.Dataset(df[is_valid], label=y[is_valid], reference=train) if is_valid.any() else None

    def train_one(params: dict) -> lgb.Booster:
        callbacks = [lgb.early_stopping(EARLY_STOPPING, verbose=False)] if valid is not None else []
        return lgb.train(
            {**BASE_PARAMS, **params, "seed": seed},
            train,
            num_boost_round=MAX_ROUNDS,
            valid_sets=[valid] if valid is not None else None,
            callbacks=callbacks,
        )

    boosters = {q: train_one({"alpha": q}) for q in QUANTILES}
    return QuantileModel(boosters, train_one(MEAN_PARAMS))
