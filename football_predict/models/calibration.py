"""
Calibration and Reliability Analysis module.

Provides:
- Probability calibration (Isotonic Regression and Platt Sigmoid scaling)
- Calibration curves (Reliability Diagrams)
- Brier score calculation and Murphy decomposition (Reliability, Resolution, Uncertainty)
- Expected Calibration Error (ECE) and Maximum Calibration Error (MCE)
"""

from typing import Dict, Any, Tuple, List, Optional
import numpy as np
from sklearn.calibration import CalibratedClassifierCV, calibration_curve
from sklearn.metrics import brier_score_loss, log_loss


class ModelCalibrator:
    def __init__(self, base_estimator: Any, method: str = "isotonic", cv: int = 3):
        self.base_estimator = base_estimator
        self.method = method
        self.cv = cv
        self.calibrated_model = CalibratedClassifierCV(
            estimator=self.base_estimator,
            method=self.method,
            cv=self.cv,
        )

    def fit(self, X: np.ndarray, y: np.ndarray):
        self.calibrated_model.fit(X, y)
        return self

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        return self.calibrated_model.predict_proba(X)

    def predict(self, X: np.ndarray) -> np.ndarray:
        return self.calibrated_model.predict(X)


def compute_calibration_curve(
    y_true: np.ndarray,
    y_prob: np.ndarray,
    n_bins: int = 10,
) -> Dict[str, Any]:
    """
    Computes decile calibration curve and calibration error metrics.

    Args:
        y_true: Ground truth binary targets (1 for NO streak, 0 for YES streak)
        y_prob: Predicted probability for target 1 (NO streak)
        n_bins: Number of bins for reliability diagram

    Returns:
        Dict with prob_true, prob_pred, bin_counts, ECE, MCE, and Brier score.
    """
    prob_true, prob_pred = calibration_curve(y_true, y_prob, n_bins=n_bins, strategy="uniform")

    # Bin counts and ECE calculation
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    binids = np.digitize(y_prob, bins) - 1
    binids = np.clip(binids, 0, n_bins - 1)

    bin_counts = np.bincount(binids, minlength=n_bins)
    total_samples = len(y_true)

    ece = 0.0
    mce = 0.0
    bin_details = []

    for i in range(n_bins):
        mask = binids == i
        count = int(bin_counts[i])
        if count > 0:
            avg_pred = float(np.mean(y_prob[mask]))
            avg_true = float(np.mean(y_true[mask]))
            diff = abs(avg_pred - avg_true)
            ece += (count / total_samples) * diff
            mce = max(mce, diff)
            bin_details.append({
                "bin_idx": i,
                "bin_range": f"{bins[i]:.2f}-{bins[i+1]:.2f}",
                "count": count,
                "mean_pred": round(avg_pred, 4),
                "fraction_positive": round(avg_true, 4),
                "calibration_gap": round(diff, 4),
            })

    # Brier Score and Decomposition
    brier = float(brier_score_loss(y_true, y_prob))
    base_rate = float(np.mean(y_true))
    uncertainty = base_rate * (1.0 - base_rate)

    # Resolution and Reliability decomposition
    reliability = 0.0
    resolution = 0.0
    for b in bin_details:
        w = b["count"] / total_samples
        reliability += w * ((b["mean_pred"] - b["fraction_positive"]) ** 2)
        resolution += w * ((b["fraction_positive"] - base_rate) ** 2)

    return {
        "brier_score": round(brier, 5),
        "expected_calibration_error": round(float(ece), 5),
        "maximum_calibration_error": round(float(mce), 5),
        "brier_decomposition": {
            "reliability": round(float(reliability), 5),  # Lower is better (0 = perfectly calibrated)
            "resolution": round(float(resolution), 5),    # Higher is better
            "uncertainty": round(float(uncertainty), 5),  # Intrinsic difficulty of problem
        },
        "prob_true": [round(float(p), 4) for p in prob_true],
        "prob_pred": [round(float(p), 4) for p in prob_pred],
        "bin_details": bin_details,
    }
