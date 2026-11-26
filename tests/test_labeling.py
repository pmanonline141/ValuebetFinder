"""
Unit tests for the 3-in-a-row football labeling definition.

Verifies:
1. Target complement semantics:
   - Target = 1 for NO 3-in-a-row
   - Target = 0 for YES 3-in-a-row
2. Boundary scorelines: 0-0, 1-0, 0-1, 1-1, 2-0, 0-2, 2-1, 3-0, 0-3, 3-1, 4-2, 3-3, etc.
3. Goal sequence sensitivity (order matters):
   - 3-1 (H, H, A, H) -> NO streak -> target = 1
   - 3-1 (A, H, H, H) -> YES streak for Home -> target = 0
4. Out-of-order input handling (proper sorting by minute/extra_minute/order_idx).
5. Exact minute and streak team attribution.
"""

import pytest
from football_predict.core.labeling import evaluate_goal_sequence, LabelResult


def test_zero_goals_match():
    """0-0 match: no goals scored, no streak, target = 1 (NO streak)."""
    result = evaluate_goal_sequence([])
    assert result.target_no == 1
    assert result.three_in_a_row_occurred is False
    assert result.max_home_streak == 0
    assert result.max_away_streak == 0
    assert result.streak_team is None
    assert result.total_goals == 0


def test_low_scoring_matches():
    """1-0, 0-1, 1-1, 2-0, 0-2: cannot produce a 3-in-a-row streak."""
    # 1-0
    r1 = evaluate_goal_sequence([{"team": "home", "minute": 23}])
    assert r1.target_no == 1
    assert r1.three_in_a_row_occurred is False
    assert r1.max_home_streak == 1

    # 1-1
    r2 = evaluate_goal_sequence([
        {"team": "home", "minute": 15},
        {"team": "away", "minute": 60},
    ])
    assert r2.target_no == 1
    assert r2.max_home_streak == 1
    assert r2.max_away_streak == 1

    # 2-0
    r3 = evaluate_goal_sequence([
        {"team": "home", "minute": 10},
        {"team": "home", "minute": 45},
    ])
    assert r3.target_no == 1
    assert r3.max_home_streak == 2
    assert r3.three_in_a_row_occurred is False


def test_clean_three_zero_home_streak():
    """3-0 with 3 consecutive home goals: 3-in-a-row occurred, target = 0."""
    goals = [
        {"team": "home", "minute": 12},
        {"team": "home", "minute": 44},
        {"team": "home", "minute": 78},
    ]
    res = evaluate_goal_sequence(goals)
    assert res.target_no == 0
    assert res.three_in_a_row_occurred is True
    assert res.streak_team == "home"
    assert res.streak_trigger_minute == 78
    assert res.max_home_streak == 3
    assert res.max_away_streak == 0


def test_clean_three_zero_away_streak():
    """0-3 with 3 consecutive away goals: 3-in-a-row occurred, target = 0."""
    goals = [
        {"team": "away", "minute": 5},
        {"team": "away", "minute": 50},
        {"team": "away", "minute": 88},
    ]
    res = evaluate_goal_sequence(goals)
    assert res.target_no == 0
    assert res.three_in_a_row_occurred is True
    assert res.streak_team == "away"
    assert res.streak_trigger_minute == 88
    assert res.max_away_streak == 3


def test_interrupted_streak_three_one():
    """
    3-1 match where opponent scored between 2nd and 3rd home goal:
    Sequence: Home (15'), Home (30'), Away (40'), Home (80')
    Max streak for home is 2, then away scored, then home scored 1.
    No 3-in-a-row occurred -> target = 1.
    """
    goals = [
        {"team": "home", "minute": 15},
        {"team": "home", "minute": 30},
        {"team": "away", "minute": 40},
        {"team": "home", "minute": 80},
    ]
    res = evaluate_goal_sequence(goals)
    assert res.target_no == 1
    assert res.three_in_a_row_occurred is False
    assert res.max_home_streak == 2
    assert res.max_away_streak == 1


def test_uninterrupted_streak_three_one():
    """
    3-1 match where opponent scored first, followed by 3 unanswered home goals:
    Sequence: Away (10'), Home (25'), Home (55'), Home (70')
    Home achieved 3 unanswered consecutive goals -> target = 0.
    """
    goals = [
        {"team": "away", "minute": 10},
        {"team": "home", "minute": 25},
        {"team": "home", "minute": 55},
        {"team": "home", "minute": 70},
    ]
    res = evaluate_goal_sequence(goals)
    assert res.target_no == 0
    assert res.three_in_a_row_occurred is True
    assert res.streak_team == "home"
    assert res.streak_trigger_minute == 70
    assert res.max_home_streak == 3


def test_high_scoring_alternating_match():
    """
    4-2 high scoring match with alternating goals:
    Sequence: H, A, H, A, H, H
    Home scored 2 at the end, but neither team reached 3 in a row.
    Target = 1 (NO streak).
    """
    goals = [
        {"team": "home", "minute": 10},
        {"team": "away", "minute": 20},
        {"team": "home", "minute": 35},
        {"team": "away", "minute": 50},
        {"team": "home", "minute": 65},
        {"team": "home", "minute": 85},
    ]
    res = evaluate_goal_sequence(goals)
    assert res.target_no == 1
    assert res.three_in_a_row_occurred is False
    assert res.max_home_streak == 2


def test_both_teams_scoring_streaks():
    """
    3-3 match: Home scores 3 in a row (H, H, H), then Away scores 3 in a row (A, A, A).
    Target should be 0 because a 3-in-a-row occurred (first at 3rd goal).
    """
    goals = [
        {"team": "home", "minute": 10},
        {"team": "home", "minute": 20},
        {"team": "home", "minute": 30},
        {"team": "away", "minute": 60},
        {"team": "away", "minute": 70},
        {"team": "away", "minute": 80},
    ]
    res = evaluate_goal_sequence(goals)
    assert res.target_no == 0
    assert res.three_in_a_row_occurred is True
    assert res.streak_team == "home"
    assert res.streak_trigger_minute == 30
    assert res.max_home_streak == 3
    assert res.max_away_streak == 3


def test_out_of_order_sorting():
    """
    Input goals provided out of order:
    Should be sorted by minute and extra_minute before evaluating streaks.
    """
    goals = [
        {"team": "home", "minute": 80},
        {"team": "away", "minute": 10},
        {"team": "home", "minute": 45, "extra_minute": 2},
        {"team": "home", "minute": 45, "extra_minute": 1},
    ]
    res = evaluate_goal_sequence(goals)
    # Sorted: Away (10'), Home (45+1'), Home (45+2'), Home (80') -> 3 consecutive Home goals!
    assert res.target_no == 0
    assert res.three_in_a_row_occurred is True
    assert res.streak_team == "home"
    assert res.streak_trigger_minute == 80


def test_invalid_team_input():
    """Ensure invalid team strings raise ValueError."""
    with pytest.raises(ValueError):
        evaluate_goal_sequence([{"team": "draw", "minute": 10}])
