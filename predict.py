"""
Prediction Interface & Value Bet CLI for Football 3-In-A-Row System.

Usage:
  python predict.py --home "Arsenal" --away "Chelsea" --league "PL"
  python predict.py --home "Manchester City" --away "Southampton" --league "PL" --odds-no 1.35 --odds-yes 3.60
"""

import sys
import argparse
import json
from pathlib import Path
from datetime import datetime
import numpy as np
import pandas as pd

from football_predict.data.schemas import MatchRecord
from football_predict.features.engineering import FeaturePipeline
from football_predict.pipeline.versioning import ModelRegistry


def predict_fixture(
    home_team: str,
    away_team: str,
    league_id: str = "PL",
    match_date: str = None,
    odds_no: float = None,
    odds_yes: float = None,
    registry_dir: str = "models_store",
):
    match_date = match_date or datetime.utcnow().strftime("%Y-%m-%dT15:00:00Z")

    # Load active model version from registry
    registry = ModelRegistry(registry_dir)
    version_id, bundle, meta = registry.load_active_bundle()

    feature_cols = bundle["feature_cols"]
    calibrator = bundle["calibrator"]
    log_baseline = bundle["log_baseline"]
    poisson_baseline = bundle["poisson_baseline"]
    explainer = bundle["explainer"]
    value_engine = bundle["value_engine"]

    # Load historical matches to construct real pre-match context
    data_file = Path("data/curated_matches.json")
    if data_file.exists():
        with open(data_file, "r", encoding="utf-8") as f:
            raw_matches = json.load(f)
        matches = [MatchRecord.from_dict(m) for m in raw_matches]
    else:
        matches = []

    # Create dummy fixture at match_date
    fixture = MatchRecord(
        match_id=f"fixture_{home_team}_{away_team}",
        league_id=league_id,
        season="2025-2026",
        utc_date=match_date,
        home_team=home_team,
        away_team=away_team,
        home_score=0,
        away_score=0,
        target_no=1,
    )

    combined_matches = matches + [fixture]
    pipeline = FeaturePipeline()
    df = pipeline.build_features_dataframe(combined_matches)

    # Extract target row
    fixture_row = df[df["match_id"] == fixture.match_id].iloc[0]
    X_fixture = fixture_row[feature_cols].values.reshape(1, -1).astype(float)

    # 1. Model Predictions
    prob_no_calibrated = float(calibrator.predict_proba(X_fixture)[0, 1])
    prob_yes = 1.0 - prob_no_calibrated

    # Baselines
    X_scaled = log_baseline.scaler.transform(X_fixture)
    prob_no_logistic = float(log_baseline.pipeline.predict_proba(X_fixture)[0, 1])
    prob_no_poisson = float(poisson_baseline.predict_proba(X_fixture, feature_names=feature_cols)[0, 1])

    # 2. Driver Explanations
    explanation = explainer.explain_instance(
        features=X_fixture[0],
        predicted_prob_no=prob_no_calibrated,
        top_k=4,
    )

    # 3. Value Bet & Edge Evaluation (if odds provided)
    bet_assessment = None
    if odds_no is not None and odds_yes is not None:
        bet_assessment = value_engine.evaluate_match_bet(
            match_id=fixture.match_id,
            match_name=f"{home_team} vs {away_team}",
            model_prob_no=prob_no_calibrated,
            baseline_prob_no=prob_no_logistic,
            odds_no=float(odds_no),
            odds_yes=float(odds_yes),
        )

    # Print Clean Formatted Prediction Report
    print("\n" + "=" * 80)
    print(f"        MATCH PREDICTION REPORT: {home_team} vs {away_team} ({league_id})")
    print("=" * 80)
    print(f"Model Version:          {version_id} ({meta['created_at']})")
    print(f"Kickoff Time (UTC):     {match_date}")
    print(f"Objective:              Probability that match will NOT have 3-in-a-row goals")
    print("-" * 80)
    print(f"Calibrated Prob (NO):   {prob_no_calibrated:.1%} (Target complement)")
    print(f"Estimated Prob (YES):    {prob_yes:.1%} (3 consecutive unanswered goals)")
    print(f"Fair Decimal Odds (NO): {1.0 / max(0.01, prob_no_calibrated):.2f}")
    print("-" * 80)
    print("Baseline Comparison:")
    print(f"  - Poisson Baseline:   {prob_no_poisson:.1%}")
    print(f"  - Logistic Baseline:  {prob_no_logistic:.1%}")
    print("-" * 80)
    print("Key Prediction Drivers:")
    print("  Supporting NO 3-in-a-row (Dampening Streak Chances):")
    for s in explanation["top_supporting_factors"]:
        print(f"    [+] {s['label']:<40} : {s['actual_value']:.2f} (impact: +{s['impact']:.4f})")
    print("  Elevating Streak Risk (Favoring 3-in-a-row):")
    for o in explanation["top_opposing_factors"]:
        print(f"    [-] {o['label']:<40} : {o['actual_value']:.2f} (impact: {o['impact']:.4f})")
    print("-" * 80)
    print("Driver Summary:")
    print("  " + explanation["narrative"].replace("\n", "\n  "))

    if odds_no is not None and odds_yes is not None:
        print("=" * 80)
        print("                         VALUE BETTING ASSESSMENT                         ")
        print("=" * 80)
        if bet_assessment:
            print(f"STATUS:                 VALUE SIGNAL IDENTIFIED")
            print(f"Bookmaker Odds (NO):    {bet_assessment['market_odds']}")
            print(f"Market Fair Prob:       {bet_assessment['market_fair_prob']:.1%}")
            print(f"Model Edge:             +{bet_assessment['model_edge_pct']:.2f}%")
            print(f"Edge Over Baseline:     +{bet_assessment['edge_over_baseline_pct']:.2f}%")
            print(f"Expected Value (EV):    +{bet_assessment['expected_value_pct']:.2f}%")
            print(f"Quarter-Kelly Stake:    {bet_assessment['recommended_stake_pct']}% of bankroll")
            print(f"Out-of-sample Verified: Yes (Surpasses baseline out-of-sample)")
        else:
            print(f"STATUS:                 NO VALUE SIGNAL DETECTED")
            print(f"Reason:                 Edge did not exceed threshold ({value_engine.min_edge:.1%}) or failed out-of-sample baseline superiority test.")
    print("=" * 80 + "\n")

    return {
        "calibrated_prob_no": prob_no_calibrated,
        "prob_yes": prob_yes,
        "logistic_prob_no": prob_no_logistic,
        "poisson_prob_no": prob_no_poisson,
        "explanation": explanation,
        "bet_assessment": bet_assessment,
    }


def run_batch_predictions():
    sample_fixtures = [
        {"home": "Arsenal", "away": "Chelsea", "league": "PL", "odds_no": 1.40, "odds_yes": 3.20},
        {"home": "Manchester City", "away": "Southampton", "league": "PL", "odds_no": 1.18, "odds_yes": 5.50},
        {"home": "Real Madrid", "away": "Barcelona", "league": "PD", "odds_no": 1.45, "odds_yes": 2.90},
        {"home": "Bayern Munich", "away": "Borussia Dortmund", "league": "BL1", "odds_no": 1.38, "odds_yes": 3.40},
        {"home": "Atletico Madrid", "away": "Getafe", "league": "PD", "odds_no": 1.25, "odds_yes": 4.20},
    ]
    print("\nRunning Batch Prediction Test Across Marquee Fixtures...\n")
    for f in sample_fixtures:
        predict_fixture(
            home_team=f["home"],
            away_team=f["away"],
            league_id=f["league"],
            odds_no=f.get("odds_no"),
            odds_yes=f.get("odds_yes"),
        )


def main():
    parser = argparse.ArgumentParser(description="Predict Football NO 3-in-a-row probability.")
    parser.add_argument("--home", type=str, default=None, help="Home team name")
    parser.add_argument("--away", type=str, default=None, help="Away team name")
    parser.add_argument("--league", type=str, default="PL", help="League ID (e.g. PL, PD, BL1)")
    parser.add_argument("--date", type=str, default=None, help="Match UTC date (YYYY-MM-DDTHH:MM:SSZ)")
    parser.add_argument("--odds-no", type=float, default=None, help="Market decimal odds for NO 3-in-a-row")
    parser.add_argument("--odds-yes", type=float, default=None, help="Market decimal odds for YES 3-in-a-row")
    parser.add_argument("--batch", action="store_true", help="Run batch test on sample marquee fixtures")

    args = parser.parse_args()
    if args.batch or (args.home is None and args.away is None):
        run_batch_predictions()
    else:
        if not args.home or not args.away:
            print("Error: Both --home and --away must be provided when not running with --batch.")
            sys.exit(1)
        predict_fixture(
            home_team=args.home,
            away_team=args.away,
            league_id=args.league,
            match_date=args.date,
            odds_no=args.odds_no,
            odds_yes=args.odds_yes,
        )


if __name__ == "__main__":
    main()
