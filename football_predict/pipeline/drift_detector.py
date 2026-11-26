"""
Drift Detection Module for Football Prediction.

Monitors:
1. Feature Drift using Population Stability Index (PSI) across incoming match features.
2. Model Performance Degradation (rolling Brier score & log loss monitoring).
"""

from typing import Dict, Any, List, Tuple
import numpy as np
import pandas as pd


def calculate_psi(
    expected: np.ndarray,
    actual: np.ndarray,
    num_buckets: int = 10,
    eps: float = 1e-4,
) -> float:
    """
    Computes Population Stability Index (PSI) between baseline (expected)
    and new incoming (actual) feature distributions.
    """
    expected = expected[~np.isnan(expected)]
    actual = actual[~np.isnan(actual)]

    if len(expected) == 0 or len(actual) == 0:
        return 0.0

    # Adapt buckets for sample size
    effective_buckets = min(num_buckets, max(3, len(expected) // 25))
    quantiles = np.linspace(0, 100, effective_buckets + 1)
    percentiles = np.percentile(expected, quantiles)
    bins = np.unique(percentiles)

    if len(bins) < 2:
        return 0.0

    # Ensure open intervals at boundaries so no actual values are clipped
    bins[0] = -np.inf
    bins[-1] = np.inf

    exp_counts, _ = np.histogram(expected, bins=bins)
    act_counts, _ = np.histogram(actual, bins=bins)

    exp_pct = exp_counts / len(expected)
    act_pct = act_counts / len(actual)

    # Laplace / epsilon smoothing
    exp_pct = np.clip(exp_pct, eps, 1.0)
    act_pct = np.clip(act_pct, eps, 1.0)

    psi_val = np.sum((act_pct - exp_pct) * np.log(act_pct / exp_pct))
    return float(max(0.0, psi_val))


class DriftDetector:
    def __init__(
        self,
        baseline_df: pd.DataFrame,
        feature_cols: List[str],
        baseline_brier: float = 0.17,
        psi_warning_thresh: float = 0.10,
        psi_critical_thresh: float = 0.20,
        brier_degradation_pct: float = 0.08,
    ):
        self.baseline_df = baseline_df
        self.feature_cols = feature_cols
        self.baseline_brier = baseline_brier
        self.psi_warning_thresh = psi_warning_thresh
        self.psi_critical_thresh = psi_critical_thresh
        self.brier_degradation_pct = brier_degradation_pct

    def check_feature_drift(self, incoming_df: pd.DataFrame) -> Dict[str, Any]:
        """
        Calculates PSI for all feature columns against baseline distributions.
        """
        results: Dict[str, Dict[str, Any]] = {}
        high_drift_features = []
        moderate_drift_features = []

        for col in self.feature_cols:
            if col not in incoming_df.columns:
                continue
            exp_vals = self.baseline_df[col].values.astype(float)
            act_vals = incoming_df[col].values.astype(float)

            psi = calculate_psi(exp_vals, act_vals)
            status = "STABLE"
            if psi >= self.psi_critical_thresh:
                status = "CRITICAL_DRIFT"
                high_drift_features.append(col)
            elif psi >= self.psi_warning_thresh:
                status = "MODERATE_DRIFT"
                moderate_drift_features.append(col)

            results[col] = {
                "psi": round(psi, 4),
                "status": status,
            }

        overall_status = "STABLE"
        if high_drift_features:
            overall_status = "CRITICAL"
        elif moderate_drift_features:
            overall_status = "WARNING"

        return {
            "overall_feature_drift_status": overall_status,
            "critical_drift_count": len(high_drift_features),
            "moderate_drift_count": len(moderate_drift_features),
            "high_drift_features": high_drift_features,
            "moderate_drift_features": moderate_drift_features,
            "feature_details": results,
        }

    def check_performance_drift(
        self,
        rolling_brier: float,
        rolling_sample_size: int,
    ) -> Dict[str, Any]:
        """
        Flags when predictive power degrades out of sample.
        """
        allowed_brier = self.baseline_brier * (1.0 + self.brier_degradation_pct)
        degradation = (rolling_brier - self.baseline_brier) / max(0.01, self.baseline_brier)

        has_degraded = (rolling_brier > allowed_brier) and (rolling_sample_size >= 30)

        return {
            "baseline_brier": round(self.baseline_brier, 5),
            "current_rolling_brier": round(rolling_brier, 5),
            "relative_change_pct": round(degradation * 100.0, 2),
            "degradation_flagged": has_degraded,
            "recommendation": (
                "TRIGGER_RETRAINING: Predictive power degraded beyond acceptable threshold."
                if has_degraded
                else "PERFORMANCE_HEALTHY"
            ),
        }
