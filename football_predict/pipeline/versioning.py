"""
Model Versioning and Registry Management.

Features:
- Version tracking with timestamp, parameters, and out-of-sample metrics
- Saving and loading of trained model bundles
- Audit trail and rollback functionality
"""

import os
import json
import time
import pickle
from pathlib import Path
from typing import Dict, Any, Optional, List, Tuple


class ModelRegistry:
    def __init__(self, registry_dir: str = "models_store"):
        self.registry_dir = Path(registry_dir)
        self.registry_dir.mkdir(parents=True, exist_ok=True)
        self.manifest_path = self.registry_dir / "registry.json"
        self._ensure_manifest()

    def _ensure_manifest(self):
        if not self.manifest_path.exists():
            initial_data = {
                "active_version": None,
                "versions": {},
            }
            with open(self.manifest_path, "w", encoding="utf-8") as f:
                json.dump(initial_data, f, indent=2)

    def _read_manifest(self) -> Dict[str, Any]:
        with open(self.manifest_path, "r", encoding="utf-8") as f:
            return json.load(f)

    def _write_manifest(self, data: Dict[str, Any]):
        with open(self.manifest_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)

    def save_version(
        self,
        model_bundle: Dict[str, Any],
        metrics: Dict[str, Any],
        hyperparameters: Dict[str, Any],
        feature_names: List[str],
        notes: str = "",
    ) -> str:
        """
        Saves a new model version bundle and updates the registry manifest.
        """
        version_id = f"v_{int(time.time())}"
        version_dir = self.registry_dir / version_id
        version_dir.mkdir(parents=True, exist_ok=True)

        bundle_path = version_dir / "model_bundle.pkl"
        with open(bundle_path, "wb") as f:
            pickle.dump(model_bundle, f)

        metadata = {
            "version_id": version_id,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "metrics": metrics,
            "hyperparameters": hyperparameters,
            "feature_count": len(feature_names),
            "feature_names": feature_names,
            "notes": notes,
            "bundle_file": str(bundle_path.relative_to(self.registry_dir)),
        }

        with open(version_dir / "metadata.json", "w", encoding="utf-8") as f:
            json.dump(metadata, f, indent=2)

        manifest = self._read_manifest()
        manifest["versions"][version_id] = metadata
        # Default to making the latest version active
        manifest["active_version"] = version_id
        self._write_manifest(manifest)

        return version_id

    def load_active_bundle(self) -> Tuple[str, Dict[str, Any], Dict[str, Any]]:
        manifest = self._read_manifest()
        active_id = manifest.get("active_version")
        if not active_id or active_id not in manifest["versions"]:
            raise ValueError("No active model version found in registry.")

        return self.load_version(active_id)

    def load_version(self, version_id: str) -> Tuple[str, Dict[str, Any], Dict[str, Any]]:
        manifest = self._read_manifest()
        if version_id not in manifest["versions"]:
            raise ValueError(f"Version {version_id} does not exist in registry.")

        version_dir = self.registry_dir / version_id
        bundle_path = version_dir / "model_bundle.pkl"
        meta_path = version_dir / "metadata.json"

        with open(bundle_path, "rb") as f:
            bundle = pickle.load(f)
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)

        return version_id, bundle, meta

    def rollback(self, target_version_id: str):
        manifest = self._read_manifest()
        if target_version_id not in manifest["versions"]:
            raise ValueError(f"Cannot rollback: version {target_version_id} not found.")

        manifest["active_version"] = target_version_id
        self._write_manifest(manifest)

    def list_versions(self) -> List[Dict[str, Any]]:
        manifest = self._read_manifest()
        return list(manifest["versions"].values())
