"""
Continuous Learning and Automated Pipeline Engine.

Handles:
1. Ingesting new completed match results on a schedule
2. Recomputing time-ordered features (zero leakage)
3. Running feature drift (PSI) and performance degradation detection
4. Retraining and model promotion/rollback management
5. Audit logging
"""

import os
import json
import time
import logging
from pathlib import Path
from typing import Dict, Any, List, Optional
import pandas as pd

from football_predict.data.schemas import MatchRecord
from football_predict.features.engineering import FeaturePipeline
from football_predict.pipeline.drift_detector import DriftDetector
from football_predict.pipeline.versioning import ModelRegistry
from football_predict.pipeline.train import run_training_pipeline, load_configuration

logger = logging.getLogger("ContinuousLearning")


class ContinuousLearningEngine:
    def __init__(self, config_path: str = "config/config.yaml", registry_dir: str = "models_store"):
        self.config = load_configuration(config_path)
        self.registry = ModelRegistry(registry_dir)
        self.log_file = Path(registry_dir) / "continuous_learning_log.json"
        self._ensure_log()

    def _ensure_log(self):
        if not self.log_file.exists():
            with open(self.log_file, "w", encoding="utf-8") as f:
                json.dump([], f, indent=2)

    def _append_audit_log(self, entry: Dict[str, Any]):
        with open(self.log_file, "r", encoding="utf-8") as f:
            logs = json.load(f)
        logs.append(entry)
        with open(self.log_file, "w", encoding="utf-8") as f:
            json.dump(logs, f, indent=2)

    def ingest_and_evaluate_cycle(
        self,
        new_matches: Optional[List[MatchRecord]] = None,
        force_retrain: bool = False,
    ) -> Dict[str, Any]:
        """
        Executes one continuous learning cycle:
        1. Loads current active model
        2. Ingests new matches
        3. Tests feature drift (PSI) and rolling error
        4. Retrains if drift detected or schedule triggered
        5. Promotes or rolls back based on audit rules
        """
        timestamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        logger.info(f"Starting continuous learning cycle at {timestamp}...")

        # 1. Load active model
        active_id, bundle, active_meta = self.registry.load_active_bundle()
        feature_cols = bundle["feature_cols"]
        active_brier = active_meta.get("metrics", {}).get("gbm", {}).get("brier_score", 0.20)

        # 2. Check incoming dataset
        data_file = Path("data/curated_matches.json")
        with open(data_file, "r", encoding="utf-8") as f:
            existing_records = [MatchRecord.from_dict(m) for m in json.load(f)]

        if new_matches:
            logger.info(f"Appending {len(new_matches)} newly completed matches...")
            existing_records.extend(new_matches)
            with open(data_file, "w", encoding="utf-8") as f:
                json.dump([m.to_dict() for m in existing_records], f, indent=2)

        # 3. Recompute features
        pipeline = FeaturePipeline()
        df = pipeline.build_features_dataframe(existing_records)

        # Split baseline reference (earlier seasons) vs recent batch (last 200 matches)
        baseline_df = df.iloc[:-100]
        recent_df = df.iloc[-100:]

        drift_cfg = self.config.get("continuous_learning", {}).get("drift_detection", {})
        detector = DriftDetector(
            baseline_df=baseline_df,
            feature_cols=feature_cols,
            baseline_brier=active_brier,
            psi_warning_thresh=drift_cfg.get("psi_warning_threshold", 0.10),
            psi_critical_thresh=drift_cfg.get("psi_critical_threshold", 0.20),
            brier_degradation_pct=drift_cfg.get("brier_score_degradation_pct", 0.08),
        )

        drift_report = detector.check_feature_drift(recent_df)
        logger.info(f"Drift Analysis Status: {drift_report['overall_feature_drift_status']}")

        should_retrain = (
            force_retrain
            or drift_report["overall_feature_drift_status"] in ("CRITICAL", "WARNING")
        )

        retrain_result = None
        promoted = False

        if should_retrain:
            logger.info("Retraining triggered by drift check / schedule...")
            new_metrics = run_training_pipeline()
            new_active_id, _, new_meta = self.registry.load_active_bundle()

            new_brier = new_meta.get("metrics", {}).get("gbm", {}).get("brier_score", 999.0)

            # Promotion gate: New model must not regress beyond acceptable margin
            if new_brier <= active_brier * 1.05:
                promoted = True
                logger.info(f"New model {new_active_id} promoted to ACTIVE (Brier: {new_brier:.4f}).")
            else:
                logger.warning(
                    f"New model {new_active_id} regressed (Brier: {new_brier:.4f} vs active {active_brier:.4f}). Rolling back to {active_id}."
                )
                self.registry.rollback(active_id)
                promoted = False

            retrain_result = {
                "candidate_version": new_active_id,
                "promoted": promoted,
                "candidate_brier": new_brier,
                "active_brier": active_brier,
            }

        cycle_summary = {
            "timestamp": timestamp,
            "active_version": active_id if not promoted else new_active_id,
            "drift_status": drift_report["overall_feature_drift_status"],
            "critical_drift_features": drift_report["high_drift_features"],
            "retrained": should_retrain,
            "retrain_details": retrain_result,
        }

        self._append_audit_log(cycle_summary)
        logger.info("Continuous learning cycle completed successfully.")
        return cycle_summary


if __name__ == "__main__":
    engine = ContinuousLearningEngine()
    result = engine.ingest_and_evaluate_cycle(force_retrain=False)
    print(json.dumps(result, indent=2))
