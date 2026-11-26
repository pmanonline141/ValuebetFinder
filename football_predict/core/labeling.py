"""
Core labeling logic for the football 3-in-a-row prediction system.

Exact Definition:
A '3-in-a-row' event occurs when one team scores three consecutive goals in the
match, with no goal by the opponent between the first and third of those goals.

Target representation:
Because the objective is to predict that a match will NOT end with any team
scoring 3 goals in a row, the target is the COMPLEMENT:
- Target = 1: NO 3-in-a-row occurred (neither team scored 3 consecutive unanswered goals).
- Target = 0: YES, a 3-in-a-row event occurred (one team scored 3+ consecutive goals).
"""

from dataclasses import dataclass, field
from typing import List, Dict, Any, Optional, Tuple


@dataclass
class GoalEvent:
    team: str  # 'home' or 'away'
    minute: int
    extra_minute: int = 0
    order_idx: int = 0
    scorer: Optional[str] = None
    is_own_goal: bool = False  # If own goal, team is already normalized to benefiting team

    def sort_key(self) -> Tuple[int, int, int]:
        return (self.minute, self.extra_minute, self.order_idx)


@dataclass
class LabelResult:
    # Target value: 1 for NO 3-in-a-row (Complement), 0 for YES 3-in-a-row
    target_no: int
    three_in_a_row_occurred: bool
    max_home_streak: int
    max_away_streak: int
    streak_team: Optional[str] = None
    streak_trigger_minute: Optional[int] = None
    total_home_goals: int = 0
    total_away_goals: int = 0
    total_goals: int = 0
    goal_sequence: List[str] = field(default_factory=list)


def evaluate_goal_sequence(goals: List[Dict[str, Any]]) -> LabelResult:
    """
    Evaluates a chronological list of goal events according to the exact
    3-in-a-row specification.

    Args:
        goals: List of goal dictionaries. Each dict should have:
               - 'team': 'home' or 'away' (case-insensitive)
               - 'minute': integer match minute
               - optional 'extra_minute': stoppage time minute (default 0)
               - optional 'order_idx': disambiguation index (default 0)
               - optional 'is_own_goal': bool

    Returns:
        LabelResult with target_no (1 if NO streak, 0 if YES streak) and metadata.
    """
    if not goals:
        return LabelResult(
            target_no=1,
            three_in_a_row_occurred=False,
            max_home_streak=0,
            max_away_streak=0,
            streak_team=None,
            streak_trigger_minute=None,
            total_home_goals=0,
            total_away_goals=0,
            total_goals=0,
            goal_sequence=[],
        )

    # Normalize and sort goals
    parsed_goals: List[GoalEvent] = []
    for idx, g in enumerate(goals):
        team_raw = str(g.get("team", "")).strip().lower()
        if team_raw not in ("home", "away"):
            raise ValueError(f"Goal event team must be 'home' or 'away', got: {team_raw}")

        minute = int(g.get("minute", 0))
        extra_minute = int(g.get("extra_minute", 0) or 0)
        order_idx = int(g.get("order_idx", idx))
        scorer = g.get("scorer")
        is_own_goal = bool(g.get("is_own_goal", False))

        parsed_goals.append(
            GoalEvent(
                team=team_raw,
                minute=minute,
                extra_minute=extra_minute,
                order_idx=order_idx,
                scorer=scorer,
                is_own_goal=is_own_goal,
            )
        )

    parsed_goals.sort(key=lambda x: x.sort_key())

    current_team: Optional[str] = None
    current_streak = 0
    max_home_streak = 0
    max_away_streak = 0
    three_in_a_row_occurred = False
    streak_team: Optional[str] = None
    streak_trigger_minute: Optional[int] = None

    goal_sequence: List[str] = []
    total_home = 0
    total_away = 0

    for goal in parsed_goals:
        goal_sequence.append(goal.team)
        if goal.team == "home":
            total_home += 1
        else:
            total_away += 1

        if goal.team == current_team:
            current_streak += 1
        else:
            current_team = goal.team
            current_streak = 1

        if current_team == "home":
            if current_streak > max_home_streak:
                max_home_streak = current_streak
        else:
            if current_streak > max_away_streak:
                max_away_streak = current_streak

        # Check for 3-in-a-row event
        if current_streak >= 3 and not three_in_a_row_occurred:
            three_in_a_row_occurred = True
            streak_team = current_team
            streak_trigger_minute = goal.minute

    # Target is the complement:
    # 1 if NO team scored 3 in a row
    # 0 if a 3-in-a-row event occurred
    target_no = 0 if three_in_a_row_occurred else 1

    return LabelResult(
        target_no=target_no,
        three_in_a_row_occurred=three_in_a_row_occurred,
        max_home_streak=max_home_streak,
        max_away_streak=max_away_streak,
        streak_team=streak_team,
        streak_trigger_minute=streak_trigger_minute,
        total_home_goals=total_home,
        total_away_goals=total_away,
        total_goals=total_home + total_away,
        goal_sequence=goal_sequence,
    )
