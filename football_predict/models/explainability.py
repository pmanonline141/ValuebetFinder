"""
Prediction Explainability Engine.
Produces human-readable explanations of the main drivers behind each prediction.
"""

from typing import Dict, Any, List, Tuple
import numpy as np


FEATURE_LABELS = {
    "home_att_strength_l10": "Home Attacking Strength (Quality-Adjusted)",
    "away_att_strength_l10": "Away Attacking Strength (Quality-Adjusted)",
    "home_def_strength_l10": "Home Defensive Vulnerability",
    "away_def_strength_l10": "Away Defensive Vulnerability",
    "home_clean_sheet_rate_l10": "Home Clean Sheet Frequency",
    "away_clean_sheet_rate_l10": "Away Clean Sheet Frequency",
    "home_failed_to_score_rate_l10": "Home Failure-to-Score Frequency",
    "away_failed_to_score_rate_l10": "Away Failure-to-Score Frequency",
    "home_goal_variance_l10": "Home Goal Distribution Volatility",
    "away_goal_variance_l10": "Away Goal Distribution Volatility",
    "home_streak_concede_rate_l10": "Home Streak Concession Tendency",
    "away_streak_concede_rate_l10": "Away Streak Concession Tendency",
    "home_streak_score_rate_l10": "Home Streak Scoring Tendency",
    "away_streak_score_rate_l10": "Away Streak Scoring Tendency",
    "home_form_pts_l5": "Home Recent Form (Points/Game)",
    "away_form_pts_l5": "Away Recent Form (Points/Game)",
    "home_split_att_l5": "Home-Specific Scoring Rate",
    "away_split_att_l5": "Away-Specific Scoring Rate",
    "home_tempo_shots_l10": "Home Shot Volume",
    "away_tempo_shots_l10": "Away Shot Volume",
    "home_tempo_possession_l10": "Home Ball Possession",
    "away_tempo_possession_l10": "Away Ball Possession",
    "home_rest_days": "Home Days of Rest",
    "away_rest_days": "Away Days of Rest",
    "home_congestion_14d": "Home Schedule Congestion (14d)",
    "away_congestion_14d": "Away Schedule Congestion (14d)",
    "league_no_streak_rate": "League Historical Non-Streak Baseline",
    "league_avg_goals": "League Scoring Pace",
    "h2h_no_streak_rate": "H2H Historical Non-Streak Rate (Shrunk)",
    "h2h_avg_goals": "H2H Scoring Average",
    "expected_total_goals_proxy": "Projected Scoring Intensity Interaction",
    "att_def_asymmetry": "Attack/Defense Mismatch Asymmetry",
    "joint_defensive_strength": "Joint Defensive Resiliency",
    "rest_days_diff": "Net Rest Advantage",
    "congestion_diff": "Net Schedule Fatigue",
    "is_cup_match": "Knockout Match Format",
}


class PredictionExplainer:
    def __init__(self, feature_names: List[str], feature_means: np.ndarray, global_importances: Dict[str, float]):
        self.feature_names = feature_names
        self.feature_means = feature_means
        self.global_importances = global_importances

    def explain_instance(
        self,
        features: np.ndarray,
        predicted_prob_no: float,
        top_k: int = 5,
    ) -> Dict[str, Any]:
        """
        Computes local feature contribution approximations for a single prediction.
        """
        # Feature deviation from training baseline mean
        deltas = features - self.feature_means

        drivers = []
        for i, fname in enumerate(self.feature_names):
            val = float(features[i])
            mean_val = float(self.feature_means[i])
            delta = float(deltas[i])
            global_weight = self.global_importances.get(fname, 0.0)

            # Directional sign:
            # High defensive strength, high clean sheets, high H2H non-streak -> increases P(NO)
            # High asymmetry, high expected goals, high streak score rate -> decreases P(NO)
            is_positive_contributor = fname in (
                "joint_defensive_strength",
                "home_clean_sheet_rate_l10",
                "away_clean_sheet_rate_l10",
                "home_failed_to_score_rate_l10",
                "away_failed_to_score_rate_l10",
                "league_no_streak_rate",
                "h2h_no_streak_rate",
            )
            is_negative_contributor = fname in (
                "att_def_asymmetry",
                "expected_total_goals_proxy",
                "home_streak_score_rate_l10",
                "away_streak_score_rate_l10",
                "home_att_strength_l10",
                "away_att_strength_l10",
                "home_goal_variance_l10",
                "away_goal_variance_l10",
            )

            if is_positive_contributor:
                impact = delta * global_weight
            elif is_negative_contributor:
                impact = -delta * global_weight
            else:
                impact = delta * global_weight * 0.5

            drivers.append({
                "feature": fname,
                "label": FEATURE_LABELS.get(fname, fname),
                "actual_value": round(val, 3),
                "baseline_mean": round(mean_val, 3),
                "impact": round(impact, 4),
                "direction": "supports_NO" if impact >= 0 else "supports_STREAK",
            })

        # Sort drivers by absolute magnitude of impact
        drivers.sort(key=lambda d: abs(d["impact"]), reverse=True)

        top_supporting = [d for d in drivers if d["impact"] >= 0][:top_k]
        top_opposing = [d for d in drivers if d["impact"] < 0][:top_k]

        # Natural language summary
        narrative = self._generate_narrative(
            predicted_prob_no,
            top_supporting,
            top_opposing,
        )

        return {
            "predicted_prob_no": round(predicted_prob_no, 4),
            "top_drivers": drivers[: top_k * 2],
            "top_supporting_factors": top_supporting,
            "top_opposing_factors": top_opposing,
            "narrative": narrative,
        }

    def _generate_narrative(
        self,
        prob: float,
        supporting: List[Dict[str, Any]],
        opposing: List[Dict[str, Any]],
    ) -> str:
        lines = []
        if prob >= 0.75:
            lines.append(f"High confidence NO-streak ({prob:.1%}):")
        elif prob >= 0.60:
            lines.append(f"Moderate confidence NO-streak ({prob:.1%}):")
        else:
            lines.append(f"Elevated streak risk detected (NO-streak probability only {prob:.1%}):")

        if supporting:
            top_s = supporting[0]
            lines.append(
                f"- Primary supporting factor: {top_s['label']} is {top_s['actual_value']:.2f} "
                f"(vs avg {top_s['baseline_mean']:.2f}), dampening streak chances."
            )
        if opposing:
            top_o = opposing[0]
            lines.append(
                f"- Primary risk factor: {top_o['label']} is {top_o['actual_value']:.2f} "
                f"(vs avg {top_o['baseline_mean']:.2f}), elevating streak potential."
            )

        return "\n".join(lines)
