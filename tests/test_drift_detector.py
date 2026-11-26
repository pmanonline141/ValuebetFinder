"""
Unit tests for drift detection and PSI calculation.
"""

import pytest
import numpy as np
import pandas as pd
from football_predict.pipeline.drift_detector import calculate_psi, DriftDetector


def test_psi_identical_distributions():
    """Identical distributions should have PSI very close to 0."""
    data = np.random.normal(10.0, 2.0, size=1000)
    psi = calculate_psi(data, data)
    assert psi < 0.05


def test_psi_drifted_distribution():
    """Significantly shifted distribution should trigger high PSI (> 0.20)."""
    base = np.random.normal(10.0, 2.0, size=1000)
    drifted = np.random.normal(15.0, 2.0, size=1000)
    psi = calculate_psi(base, drifted)
    assert psi > 0.20


def test_drift_detector_pipeline():
    base_df = pd.DataFrame({
        "feature_a": np.random.normal(5.0, 1.0, size=200),
        "feature_b": np.random.uniform(0.0, 1.0, size=200),
    })

    drifted_df = pd.DataFrame({
        "feature_a": np.random.normal(12.0, 1.0, size=100),  # Heavily drifted
        "feature_b": np.random.uniform(0.0, 1.0, size=100),  # Stable
    })

    detector = DriftDetector(
        baseline_df=base_df,
        feature_cols=["feature_a", "feature_b"],
        psi_warning_thresh=0.10,
        psi_critical_thresh=0.20,
    )

    report = detector.check_feature_drift(drifted_df)
    assert report["overall_feature_drift_status"] == "CRITICAL"
    assert "feature_a" in report["high_drift_features"]
    assert "feature_b" not in report["high_drift_features"]
