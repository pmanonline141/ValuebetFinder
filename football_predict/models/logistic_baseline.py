"""
Transparent Logistic Regression baseline model.
"""

from typing import List, Dict, Any, Optional
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import Pipeline


class LogisticRegressionBaseline:
    def __init__(self, C: float = 0.1, class_weight: Optional[str] = "balanced", random_state: int = 42):
        self.C = C
        self.class_weight = class_weight
        self.random_state = random_state
        self.scaler = StandardScaler()
        self.clf = LogisticRegression(
            C=self.C,
            penalty="l2",
            solver="lbfgs",
            class_weight=self.class_weight,
            max_iter=1000,
            random_state=self.random_state,
        )
        self.pipeline = Pipeline([
            ("scaler", self.scaler),
            ("classifier", self.clf),
        ])
        self.feature_names: List[str] = []

    def fit(self, X: np.ndarray, y: np.ndarray, feature_names: Optional[List[str]] = None):
        self.feature_names = feature_names or [f"f_{i}" for i in range(X.shape[1])]
        self.pipeline.fit(X, y)
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        return self.pipeline.predict_proba(X)

    def predict(self, X: np.ndarray) -> np.ndarray:
        return self.pipeline.predict(X)

    def get_feature_importances(self) -> Dict[str, float]:
        """Returns standard linear model weights sorted by absolute magnitude."""
        coefs = self.clf.coef_[0]
        imp = {self.feature_names[i]: float(coefs[i]) for i in range(len(self.feature_names))}
        return dict(sorted(imp.items(), key=lambda item: abs(item[1]), reverse=True))
