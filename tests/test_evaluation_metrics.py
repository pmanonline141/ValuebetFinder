"""
Unit tests for evaluation metrics and calibration curves.
"""

import pytest
import numpy as np
from football_predict.pipeline.evaluation import evaluate_model_performance
from football_predict.models.calibration import compute_calibration_curve


def test_perfect_predictions_evaluation():
    y_true = np.array([1, 1, 1, 0, 0])
    y_prob_no = np.array([0.99, 0.99, 0.99, 0.01, 0.01])

    metrics = evaluate_model_performance(y_true, y_prob_no)
    assert metrics["rate_correct_no"] == 1.0
    assert metrics["rate_correct_yes"] == 1.0
    assert metrics["brier_score"] < 0.01
    assert metrics["log_loss"] < 0.05
    assert metrics["accuracy"] == 1.0


def test_class_imbalance_metrics():
    # 80% NO, 20% YES
    y_true = np.array([1] * 80 + [0] * 20)
    # Naive constant prediction equal to base rate (0.80)
    y_prob_no = np.array([0.80] * 100)

    metrics = evaluate_model_performance(y_true, y_prob_no, decision_threshold=0.50)
    assert metrics["class_counts"]["no_outcomes"] == 80
    assert metrics["class_counts"]["yes_outcomes"] == 20
    assert metrics["rate_correct_no"] == 1.0  # Predicted 1 for all
    assert metrics["rate_correct_yes"] == 0.0  # Missed all YES streaks with 0.5 threshold


def test_calibration_curve_structure():
    y_true = np.random.binomial(1, 0.75, size=500)
    y_prob = np.clip(np.random.normal(0.75, 0.15, size=500), 0.05, 0.95)

    calib = compute_calibration_curve(y_true, y_prob, n_bins=5)
    assert "brier_score" in calib
    assert "expected_calibration_error" in calib
    assert "brier_decomposition" in calib
    assert "reliability" in calib["brier_decomposition"]
    assert "resolution" in calib["brier_decomposition"]
    assert "uncertainty" in calib["brier_decomposition"]
