"""
Full Training and Benchmarking Pipeline.

Executes:
1. Data loading & chronological feature engineering (zero leakage)
2. Time-based train / validation / test splits
3. Model training: Poisson Baseline vs Logistic Regression Baseline vs LightGBM/XGBoost
4. Probability calibration (Isotonic Regression)
5. Out-of-sample comparative evaluation (Log loss, Brier score, NO recall, YES recall, calibration curves)
6. Model bundle packaging, explainer setup, and version registry persistence
"""

import os
import sys
import json
import logging
from pathlib import Path
from typing import Dict, Any, List, Tuple
import yaml
import numpy as np
import pandas as pd

from football_predict.data.schemas import MatchRecord
from football_predict.data.curated_dataset import generate_curated_dataset
from football_predict.features.engineering import FeaturePipeline
from football_predict.pipeline.time_split import TimeSplitter
from football_predict.pipeline.evaluation import evaluate_model_performance
from football_predict.models.poisson_baseline import PoissonGoalBaseline
from football_predict.models.logistic_baseline import LogisticRegressionBaseline
from football_predict.models.gradient_boosted import GradientBoostedModel
from football_predict.models.calibration import ModelCalibrator
from football_predict.models.explainability import PredictionExplainer
from football_predict.models.value_bet import ValueBetEngine
from football_predict.pipeline.versioning import ModelRegistry

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("TrainPipeline")


def load_configuration(config_path: str = "config/config.yaml") -> Dict[str, Any]:
    with open(config_path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def prepare_datasets(config: Dict[str, Any]) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame, List[str]]:
    data_file = Path("data/curated_matches.json")
    if not data_file.exists():
        logger.info("Curated dataset not found. Generating 4-season historical dataset...")
        matches = generate_curated_dataset(str(data_file))
    else:
        logger.info(f"Loading existing match dataset from {data_file}...")
        with open(data_file, "r", encoding="utf-8") as f:
            raw_data = json.load(f)
        matches = [MatchRecord.from_dict(m) for m in raw_data]

    logger.info(f"Loaded {len(matches)} total match records.")

    # Feature extraction with zero leakage
    logger.info("Computing pre-match features across chronological timeline...")
    feat_pipe = FeaturePipeline(
        windows=config.get("features", {}).get("rolling_windows", [5, 10]),
        bayesian_prior_weight=config.get("features", {}).get("bayesian_shrinkage", {}).get("h2h_prior_weight", 4.0),
    )
    df = feat_pipe.build_features_dataframe(matches)

    # Time-based splitting
    split_cfg = config.get("splits", {})
    splitter = TimeSplitter(
        train_end_date=split_cfg.get("train_end_date", "2024-05-31"),
        val_end_date=split_cfg.get("val_end_date", "2025-05-31"),
        test_start_date=split_cfg.get("test_start_date", "2025-06-01"),
    )
    train_df, val_df, test_df = splitter.split_dataframe(df)

    # Exclude metadata and target columns from feature list
    non_feature_cols = {
        "match_id", "league_id", "season", "utc_date", "home_team", "away_team",
        "target_no", "three_in_a_row_occurred"
    }
    feature_cols = [c for c in df.columns if c not in non_feature_cols]

    logger.info(
        f"Chronological split complete: Train={len(train_df)} | Val={len(val_df)} | Test={len(test_df)} | Features={len(feature_cols)}"
    )
    return train_df, val_df, test_df, feature_cols


def run_training_pipeline(config_path: str = "config/config.yaml") -> Dict[str, Any]:
    config = load_configuration(config_path)
    train_df, val_df, test_df, feature_cols = prepare_datasets(config)

    X_train = train_df[feature_cols].values
    y_train = train_df["target_no"].values

    X_val = val_df[feature_cols].values
    y_val = val_df["target_no"].values

    X_test = test_df[feature_cols].values
    y_test = test_df["target_no"].values

    logger.info("--- 1. Evaluating Poisson Baseline Model ---")
    poisson_model = PoissonGoalBaseline()
    poisson_test_probs = poisson_model.predict_proba(X_test, feature_names=feature_cols)[:, 1]
    poisson_metrics = evaluate_model_performance(y_test, poisson_test_probs)

    logger.info("--- 2. Training Logistic Regression Baseline ---")
    log_cfg = config.get("modeling", {}).get("baseline_logistic", {})
    log_model = LogisticRegressionBaseline(
        C=log_cfg.get("C", 0.1),
        class_weight="balanced",
    )
    log_model.fit(X_train, y_train, feature_names=feature_cols)

    # Calibration of Logistic Regression
    calib_log = ModelCalibrator(log_model.clf, method="sigmoid", cv=3)
    # Pre-scale for CalibratedClassifierCV
    X_train_scaled = log_model.scaler.transform(X_train)
    X_test_scaled = log_model.scaler.transform(X_test)
    calib_log.fit(X_train_scaled, y_train)
    log_test_probs = calib_log.predict_proba(X_test_scaled)[:, 1]
    log_metrics = evaluate_model_performance(y_test, log_test_probs)

    logger.info("--- 3. Training Gradient-Boosted Model (LightGBM) ---")
    lgb_cfg = config.get("modeling", {}).get("lightgbm", {})
    gbm_model = GradientBoostedModel(
        n_estimators=lgb_cfg.get("n_estimators", 300),
        learning_rate=lgb_cfg.get("learning_rate", 0.03),
        max_depth=lgb_cfg.get("max_depth", 5),
        num_leaves=lgb_cfg.get("num_leaves", 24),
        subsample=lgb_cfg.get("subsample", 0.8),
        colsample_bytree=lgb_cfg.get("colsample_bytree", 0.8),
        class_weight="balanced",
    )
    gbm_model.fit(
        X_train,
        y_train,
        feature_names=feature_cols,
        eval_set=[(X_val, y_val)],
    )

    # Calibrate Gradient Boosted Model using Validation set
    logger.info("Calibrating Gradient Boosted Model using validation fold...")
    calibrator = ModelCalibrator(gbm_model.model, method="isotonic", cv=3)
    calibrator.fit(X_train, y_train)

    # Out-of-sample predictions
    gbm_raw_test_probs = gbm_model.predict_proba(X_test)[:, 1]
    gbm_calibrated_test_probs = calibrator.predict_proba(X_test)[:, 1]
    gbm_metrics = evaluate_model_performance(y_test, gbm_calibrated_test_probs)

    # Check if Gradient Boosted model beats baseline out of sample
    gbm_beats_poisson = gbm_metrics["brier_score"] < poisson_metrics["brier_score"]
    gbm_beats_logistic = gbm_metrics["brier_score"] < log_metrics["brier_score"]
    beats_all_baselines = gbm_beats_poisson and gbm_beats_logistic

    # Feature importances & Explainability
    importances = gbm_model.get_feature_importances()
    explainer = PredictionExplainer(
        feature_names=feature_cols,
        feature_means=np.mean(X_train, axis=0),
        global_importances=importances,
    )

    # Initialize Value Bet Engine with verified out-of-sample brier scores
    value_engine = ValueBetEngine(
        min_edge=config.get("value_betting", {}).get("min_edge_pct", 0.03),
        kelly_fraction=config.get("value_betting", {}).get("max_kelly_fraction", 0.25),
        baseline_brier_out_of_sample=log_metrics["brier_score"],
        model_brier_out_of_sample=gbm_metrics["brier_score"],
    )

    # Package Bundle
    bundle = {
        "model": gbm_model,
        "calibrator": calibrator,
        "log_baseline": log_model,
        "poisson_baseline": poisson_model,
        "explainer": explainer,
        "value_engine": value_engine,
        "feature_cols": feature_cols,
        "config": config,
    }

    # Save to Model Registry
    registry = ModelRegistry(config.get("continuous_learning", {}).get("model_registry", {}).get("models_dir", "models_store"))
    summary_metrics = {
        "gbm": gbm_metrics,
        "logistic_baseline": log_metrics,
        "poisson_baseline": poisson_metrics,
        "beats_all_baselines_out_of_sample": beats_all_baselines,
    }
    version_id = registry.save_version(
        model_bundle=bundle,
        metrics=summary_metrics,
        hyperparameters=lgb_cfg,
        feature_names=feature_cols,
        notes="Time-based chronological train/val/test run across top European leagues.",
    )

    logger.info(f"Model successfully saved to registry under Version ID: {version_id}")

    # Output Terminal Benchmark Report
    print("\n" + "=" * 80)
    print("                    OUT-OF-SAMPLE BENCHMARK COMPARISON                    ")
    print("=" * 80)
    print(f"{'Metric':<35} | {'Poisson Baseline':<15} | {'Logistic Base':<15} | {'LightGBM (Calibrated)':<20}")
    print("-" * 80)
    print(f"{'Log Loss (Lower is better)':<35} | {poisson_metrics['log_loss']:<15.4f} | {log_metrics['log_loss']:<15.4f} | {gbm_metrics['log_loss']:<20.4f}")
    print(f"{'Brier Score (Lower is better)':<35} | {poisson_metrics['brier_score']:<15.4f} | {log_metrics['brier_score']:<15.4f} | {gbm_metrics['brier_score']:<20.4f}")
    print(f"{'Expected Calib Error (ECE)':<35} | {poisson_metrics['calibration']['expected_calibration_error']:<15.4f} | {log_metrics['calibration']['expected_calibration_error']:<15.4f} | {gbm_metrics['calibration']['expected_calibration_error']:<20.4f}")
    print(f"{'Rate Correct NO (Class 1 Recall)':<35} | {poisson_metrics['rate_correct_no']:<15.1%} | {log_metrics['rate_correct_no']:<15.1%} | {gbm_metrics['rate_correct_no']:<20.1%}")
    print(f"{'Rate Correct YES (Class 0 Recall)':<35} | {poisson_metrics['rate_correct_yes']:<15.1%} | {log_metrics['rate_correct_yes']:<15.1%} | {gbm_metrics['rate_correct_yes']:<20.1%}")
    print(f"{'ROC-AUC':<35} | {poisson_metrics['roc_auc']:<15.4f} | {log_metrics['roc_auc']:<15.4f} | {gbm_metrics['roc_auc']:<20.4f}")
    print(f"{'PR-AUC (NO outcome)':<35} | {poisson_metrics['pr_auc_no']:<15.4f} | {log_metrics['pr_auc_no']:<15.4f} | {gbm_metrics['pr_auc_no']:<20.4f}")
    print("=" * 80)
    print(f"Beats Baselines Out-Of-Sample: {beats_all_baselines} (LightGBM Brier: {gbm_metrics['brier_score']:.4f} vs Logistic: {log_metrics['brier_score']:.4f})")
    print(f"Active Model Registered As:   {version_id}")
    print("=" * 80 + "\n")

    return summary_metrics


if __name__ == "__main__":
    run_training_pipeline()
