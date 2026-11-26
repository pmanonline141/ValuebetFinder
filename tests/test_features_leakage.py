"""
Tests for Feature Engineering and Zero Data Leakage Verification.
"""

import pytest
import copy
from datetime import datetime
from football_predict.data.schemas import MatchRecord, MatchStats
from football_predict.features.engineering import FeaturePipeline


def create_dummy_match(
    match_id: str,
    date_str: str,
    home: str,
    away: str,
    home_score: int,
    away_score: int,
    target_no: int,
) -> MatchRecord:
    return MatchRecord(
        match_id=match_id,
        league_id="PL",
        season="2023-2024",
        utc_date=date_str,
        home_team=home,
        away_team=away,
        home_score=home_score,
        away_score=away_score,
        target_no=target_no,
        three_in_a_row_occurred=(target_no == 0),
        stats=MatchStats(
            home_shots=14,
            away_shots=8,
            home_shots_on_target=5,
            away_shots_on_target=2,
            home_possession_pct=58.0,
            away_possession_pct=42.0,
            home_xg=1.8,
            away_xg=0.7,
        ),
    )


def test_feature_generation_columns():
    pipeline = FeaturePipeline()
    m1 = create_dummy_match("M1", "2023-08-12T15:00:00Z", "Arsenal", "Chelsea", 2, 1, 1)
    m2 = create_dummy_match("M2", "2023-08-19T15:00:00Z", "Arsenal", "Liverpool", 1, 1, 1)

    df = pipeline.build_features_dataframe([m1, m2])
    assert len(df) == 2
    assert "target_no" in df.columns
    assert "home_att_strength_l10" in df.columns
    assert "away_def_strength_l10" in df.columns
    assert "league_no_streak_rate" in df.columns
    assert "h2h_no_streak_rate" in df.columns
    assert "expected_total_goals_proxy" in df.columns
    assert "rest_days_diff" in df.columns


def test_zero_temporal_data_leakage():
    """
    Leakage Test:
    Features for match M1 at t1 must NOT change if future match M2 at t2 is modified or deleted.
    """
    pipeline = FeaturePipeline()
    m1 = create_dummy_match("M1", "2023-08-12T15:00:00Z", "Arsenal", "Chelsea", 2, 1, 1)
    m2 = create_dummy_match("M2", "2023-08-19T15:00:00Z", "Arsenal", "Liverpool", 0, 3, 0)

    # Run with both matches
    df_both = pipeline.build_features_dataframe([m1, m2])
    row_m1_both = df_both[df_both["match_id"] == "M1"].iloc[0]

    # Run with ONLY M1
    df_m1_only = pipeline.build_features_dataframe([m1])
    row_m1_only = df_m1_only[df_m1_only["match_id"] == "M1"].iloc[0]

    # Run with M2 drastically altered
    m2_altered = copy.deepcopy(m2)
    m2_altered.home_score = 9
    m2_altered.away_score = 0
    m2_altered.target_no = 0
    df_altered = pipeline.build_features_dataframe([m1, m2_altered])
    row_m1_altered = df_altered[df_altered["match_id"] == "M1"].iloc[0]

    # Check numeric feature columns are exactly identical for M1 across all three runs
    feature_cols = [c for c in df_both.columns if c not in ("match_id", "league_id", "season", "utc_date", "home_team", "away_team")]
    for col in feature_cols:
        val_both = row_m1_both[col]
        val_only = row_m1_only[col]
        val_altered = row_m1_altered[col]
        assert val_both == pytest.approx(val_only), f"Leakage detected in {col}: {val_both} vs {val_only}"
        assert val_both == pytest.approx(val_altered), f"Leakage detected in {col}: {val_both} vs {val_altered}"
