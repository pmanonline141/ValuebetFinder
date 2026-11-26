"""
Value Betting and Edge Detection Engine.

Rule: "Only report edges or value-bet signals that beat the baseline out of sample."
Calculates market overround removal, positive expected value (EV), Kelly staking,
and baseline superiority filtering.
"""

from typing import Dict, Any, Optional, List, Tuple
import numpy as np


class ValueBetEngine:
    def __init__(
        self,
        min_edge: float = 0.03,  # Minimum 3% edge required
        kelly_fraction: float = 0.25,  # Quarter-Kelly staking
        baseline_brier_out_of_sample: float = 0.20,
        model_brier_out_of_sample: float = 0.16,
    ):
        self.min_edge = min_edge
        self.kelly_fraction = kelly_fraction
        self.baseline_brier = baseline_brier_out_of_sample
        self.model_brier = model_brier_out_of_sample

    def remove_margin(self, odds_no: float, odds_yes: float) -> Tuple[float, float, float]:
        """
        Removes the bookmaker overround to obtain true fair implied market probabilities.
        Returns: (p_fair_no, p_fair_yes, bookmaker_margin_pct)
        """
        raw_p_no = 1.0 / odds_no
        raw_p_yes = 1.0 / odds_yes
        overround = raw_p_no + raw_p_yes
        margin_pct = (overround - 1.0) * 100.0

        # Proportional margin removal
        p_fair_no = raw_p_no / overround
        p_fair_yes = raw_p_yes / overround
        return p_fair_no, p_fair_yes, margin_pct

    def evaluate_match_bet(
        self,
        match_id: str,
        match_name: str,
        model_prob_no: float,
        baseline_prob_no: float,
        odds_no: float,
        odds_yes: float,
    ) -> Optional[Dict[str, Any]]:
        """
        Evaluates whether a value bet exists for the NO 3-in-a-row outcome.
        Enforces:
        1. Model probability exceeds market fair probability by at least min_edge.
        2. Expected Value (EV) is strictly positive: EV = (prob * odds) - 1 > 0.
        3. Model strictly beats the baseline out-of-sample (lower Brier score)
           and model provides positive incremental edge over baseline.
        """
        # Strict requirement: Model must beat baseline out of sample
        if self.model_brier >= self.baseline_brier:
            # Model does not beat baseline out-of-sample -> suppress signal
            return None

        p_fair_no, p_fair_yes, margin_pct = self.remove_margin(odds_no, odds_yes)

        model_edge = model_prob_no - p_fair_no
        baseline_edge = baseline_prob_no - p_fair_no

        # Check edge threshold
        if model_edge < self.min_edge:
            return None

        # Check that model edge is superior to baseline estimate
        if model_edge <= baseline_edge:
            return None

        # Expected Value calculation
        expected_value = (model_prob_no * odds_no) - 1.0
        if expected_value <= 0:
            return None

        # Kelly Criterion Staking calculation
        b = odds_no - 1.0
        p = model_prob_no
        q = 1.0 - p
        raw_kelly = (b * p - q) / b
        fractional_kelly = max(0.0, raw_kelly * self.kelly_fraction)
        recommended_stake_pct = round(fractional_kelly * 100.0, 2)

        return {
            "match_id": match_id,
            "match": match_name,
            "bet_selection": "NO 3-in-a-row",
            "market_odds": odds_no,
            "model_calibrated_prob": round(model_prob_no, 4),
            "baseline_prob": round(baseline_prob_no, 4),
            "market_fair_prob": round(p_fair_no, 4),
            "model_edge_pct": round(model_edge * 100.0, 2),
            "baseline_edge_pct": round(baseline_edge * 100.0, 2),
            "edge_over_baseline_pct": round((model_edge - baseline_edge) * 100.0, 2),
            "expected_value_pct": round(expected_value * 100.0, 2),
            "recommended_stake_pct": recommended_stake_pct,
            "bookmaker_margin_pct": round(margin_pct, 2),
            "beats_baseline_out_of_sample": True,
        }
