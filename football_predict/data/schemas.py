"""
Data schemas for raw and processed football match data.
"""

from dataclasses import dataclass, field, asdict
from typing import List, Dict, Any, Optional
from datetime import datetime


@dataclass
class MatchStats:
    home_shots: Optional[int] = None
    away_shots: Optional[int] = None
    home_shots_on_target: Optional[int] = None
    away_shots_on_target: Optional[int] = None
    home_possession_pct: Optional[float] = None
    away_possession_pct: Optional[float] = None
    home_xg: Optional[float] = None
    away_xg: Optional[float] = None
    home_corners: Optional[int] = None
    away_corners: Optional[int] = None
    home_fouls: Optional[int] = None
    away_fouls: Optional[int] = None


@dataclass
class MatchRecord:
    match_id: str
    league_id: str
    season: str
    utc_date: str  # ISO 8601 string: YYYY-MM-DDTHH:MM:SSZ
    home_team: str
    away_team: str
    competition_type: str = "league"  # "league" or "cup"
    home_score: int = 0
    away_score: int = 0
    goals: List[Dict[str, Any]] = field(default_factory=list)
    stats: Optional[MatchStats] = None
    # Labeled targets
    target_no: int = 1  # 1 for NO 3-in-a-row (Complement), 0 for YES streak
    three_in_a_row_occurred: bool = False
    max_home_streak: int = 0
    max_away_streak: int = 0
    streak_team: Optional[str] = None
    streak_minute: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        return d

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "MatchRecord":
        stats_data = data.get("stats")
        stats = MatchStats(**stats_data) if stats_data and isinstance(stats_data, dict) else None
        return cls(
            match_id=str(data["match_id"]),
            league_id=str(data["league_id"]),
            season=str(data["season"]),
            utc_date=str(data["utc_date"]),
            home_team=str(data["home_team"]),
            away_team=str(data["away_team"]),
            competition_type=str(data.get("competition_type", "league")),
            home_score=int(data.get("home_score", 0)),
            away_score=int(data.get("away_score", 0)),
            goals=list(data.get("goals", [])),
            stats=stats,
            target_no=int(data.get("target_no", 1)),
            three_in_a_row_occurred=bool(data.get("three_in_a_row_occurred", False)),
            max_home_streak=int(data.get("max_home_streak", 0)),
            max_away_streak=int(data.get("max_away_streak", 0)),
            streak_team=data.get("streak_team"),
            streak_minute=data.get("streak_minute"),
        )
