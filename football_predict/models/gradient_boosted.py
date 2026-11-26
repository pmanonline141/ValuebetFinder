"""
Gradient Boosted Decision Trees Model (LightGBM / XGBoost).
"""

from typing import List, Dict, Any, Optional
import numpy as np
import lightgbm as lgb
from sklearn.base import BaseEstimator, ClassifierMixin


class GradientBoostedModel(BaseEstimator, ClassifierMixin):
    def __init__(
        self,
        n_estimators: int = 300,
        learning_rate: float = 0.03,
        max_depth: int = 5,
        num_leaves: int = 24,
        subsample: float = 0.8,
        colsample_bytree: float = 0.8,
        min_child_samples: int = 20,
        class_weight: Optional[str] = "balanced",
        random_state: int = 42,
    ):
        self.n_estimators = n_estimators
        self.learning_rate = learning_rate
        self.max_depth = max_depth
        self.num_leaves = num_leaves
        self.subsample = subsample
        self.colsample_bytree = colsample_bytree
        self.min_child_samples = min_child_samples
        self.class_weight = class_weight
        self.random_state = random_state

        self.model = lgb.LGBMClassifier(
            n_estimators=self.n_estimators,
            learning_rate=self.learning_rate,
            max_depth=self.max_depth,
            num_leaves=self.num_leaves,
            subsample=self.subsample,
            colsample_bytree=self.colsample_bytree,
            min_child_samples=self.min_child_samples,
            class_weight=self.class_weight,
            random_state=self.random_state,
            verbose=-1,
        )
        self.feature_names: List[str] = []

    def fit(
        self,
        X: np.ndarray,
        y: np.ndarray,
        feature_names: Optional[List[str]] = None,
        eval_set: Optional[List[tuple]] = None,
    ):
        self.feature_names = feature_names or [f"f_{i}" for i in range(X.shape[1])]
        self.model.fit(
            X,
            y,
            eval_set=eval_set,
        )
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        return self.model.predict_proba(X)

    def predict(self, X: np.ndarray) -> np.ndarray:
        return self.model.predict(X)

    def get_feature_importances(self) -> Dict[str, float]:
        importances = self.model.feature_importances_
        # Normalize to sum to 1.0
        tot = sum(importances)
        if tot > 0:
            importances = importances / tot
        imp_dict = {
            self.feature_names[i]: float(importances[i])
            for i in range(len(self.feature_names))
        }
        return dict(sorted(imp_dict.items(), key=lambda item: item[1], reverse=True))
