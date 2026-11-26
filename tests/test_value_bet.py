"""
Unit tests for the value betting engine and baseline superiority filtering.
"""

import pytest
from football_predict.models.value_bet import ValueBetEngine


def test_margin_removal():
    engine = ValueBetEngine()
    # Decimal odds: 1.50 for NO, 2.80 for YES
    # Implied: 1/1.50 = 0.6667, 1/2.80 = 0.3571. Sum = 1.0238 (2.38% overround)
    p_no, p_yes, margin_pct = engine.remove_margin(1.50, 2.80)
    assert p_no + p_yes == pytest.approx(1.0)
    assert p_no < (1.0 / 1.50)  # Fair probability is strictly less than raw implied
    assert margin_pct == pytest.approx(2.38, abs=0.1)


def test_value_signal_suppression_when_model_loses_to_baseline():
    """
    Requirement: "Only report edges or value-bet signals that beat the baseline out of sample."
    If model Brier (0.22) >= baseline Brier (0.19), all signals must be suppressed!
    """
    engine = ValueBetEngine(
        min_edge=0.03,
        baseline_brier_out_of_sample=0.19,
        model_brier_out_of_sample=0.22,  # Model is WORSE than baseline
    )
    signal = engine.evaluate_match_bet(
        match_id="M1",
        match_name="Team A vs Team B",
        model_prob_no=0.85,
        baseline_prob_no=0.70,
        odds_no=1.45,
        odds_yes=3.20,
    )
    assert signal is None


def test_valid_value_signal_when_model_beats_baseline():
    """
    When model Brier (0.16) < baseline Brier (0.20) and model probability
    provides a positive EV edge over fair market odds, signal is generated.
    """
    engine = ValueBetEngine(
        min_edge=0.03,
        kelly_fraction=0.25,
        baseline_brier_out_of_sample=0.20,
        model_brier_out_of_sample=0.16,  # Model is BETTER than baseline
    )
    # Market odds: 1.45 for NO (fair prob ~0.67)
    # Model prob: 0.78 (edge: ~11%)
    # Baseline prob: 0.72 (edge: ~5%)
    signal = engine.evaluate_match_bet(
        match_id="M2",
        match_name="Arsenal vs Chelsea",
        model_prob_no=0.78,
        baseline_prob_no=0.72,
        odds_no=1.45,
        odds_yes=3.10,
    )
    assert signal is not None
    assert signal["beats_baseline_out_of_sample"] is True
    assert signal["model_edge_pct"] > 3.0
    assert signal["expected_value_pct"] > 0
    assert signal["recommended_stake_pct"] > 0
