"""
Evaluation metrics module for football 3-in-a-row prediction.

Computes:
1. Log Loss (Binary Cross Entropy)
2. Brier Score
3. Rate of correct predictions for NO outcome (Target = 1 recall)
4. Rate of correct predictions for YES outcome (Target = 0 recall)
5. Precision, Recall, F1, Accuracy, and Confusion Matrix
6. ROC-AUC and PR-AUC
7. Calibration Curve and Expected Calibration Error (ECE)
"""

from typing import Dict, Any, List, Optional
import numpy as np
from sklearn.metrics import (
    log_loss,
    brier_score_loss,
    roc_auc_score,
    average_precision_score,
    accuracy_score,
    confusion_matrix,
    classification_report,
)
from football_predict.models.calibration import compute_calibration_curve


def evaluate_model_performance(
    y_true: np.ndarray,
    y_prob_no: np.ndarray,
    decision_threshold: float = 0.50,
) -> Dict[str, Any]:
    """
    Computes comprehensive evaluation metrics with explicit focus on class imbalance.

    Target semantics:
    - 1 = NO 3-in-a-row (Complement, ~70-80% majority)
    - 0 = YES 3-in-a-row occurred (~20-30% minority)
    """
    y_true = np.asarray(y_true).astype(int)
    y_prob_no = np.clip(np.asarray(y_prob_no).astype(float), 1e-6, 1.0 - 1e-6)

    # Hard predictions using threshold
    y_pred = (y_prob_no >= decision_threshold).astype(int)

    # Core probabilistic scores
    loss = float(log_loss(y_true, y_prob_no))
    brier = float(brier_score_loss(y_true, y_prob_no))

    # Confusion matrix:
    # tn: actual 0, predicted 0 (Correct YES streak predictions)
    # fp: actual 0, predicted 1 (Missed YES streak, falsely predicted NO)
    # fn: actual 1, predicted 0 (Missed NO, falsely predicted YES)
    # tp: actual 1, predicted 1 (Correct NO predictions)
    cm = confusion_matrix(y_true, y_pred, labels=[0, 1])
    tn, fp, fn, tp = cm.ravel()

    # Rate of correct predictions for NO outcome (Recall of NO / True Positive Rate)
    total_no = int(tp + fn)
    rate_correct_no = float(tp / total_no) if total_no > 0 else 0.0

    # Rate of correct predictions for YES outcome (Recall of YES / Specificity / True Negative Rate)
    total_yes = int(tn + fp)
    rate_correct_yes = float(tn / total_yes) if total_yes > 0 else 0.0

    # Overall Accuracy
    total_matches = len(y_true)
    accuracy = float(accuracy_score(y_true, y_pred))

    # Discrimination metrics
    try:
        roc_auc = float(roc_auc_score(y_true, y_prob_no))
    except Exception:
        roc_auc = 0.50

    try:
        pr_auc_no = float(average_precision_score(y_true, y_prob_no))
        # Also PR-AUC for the minority YES class
        pr_auc_yes = float(average_precision_score(1 - y_true, 1 - y_prob_no))
    except Exception:
        pr_auc_no = float(np.mean(y_true))
        pr_auc_yes = float(1.0 - np.mean(y_true))

    # Calibration analysis
    calib = compute_calibration_curve(y_true, y_prob_no, n_bins=10)

    return {
        "log_loss": round(loss, 5),
        "brier_score": round(brier, 5),
        "rate_correct_no": round(rate_correct_no, 4),    # Recall for NO outcome
        "rate_correct_yes": round(rate_correct_yes, 4),  # Recall for YES outcome
        "accuracy": round(accuracy, 4),
        "roc_auc": round(roc_auc, 4),
        "pr_auc_no": round(pr_auc_no, 4),
        "pr_auc_yes": round(pr_auc_yes, 4),
        "total_test_matches": total_matches,
        "class_counts": {
            "no_outcomes": total_no,
            "yes_outcomes": total_yes,
            "base_rate_no": round(float(total_no / total_matches), 4) if total_matches > 0 else 0.0,
        },
        "confusion_matrix": {
            "true_negatives_correct_yes": int(tn),
            "false_positives_missed_yes": int(fp),
            "false_negatives_missed_no": int(fn),
            "true_positives_correct_no": int(tp),
        },
        "calibration": calib,
    }
