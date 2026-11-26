"""
API Client for fetching football match fixtures, event timelines, and statistics.
Supports Football-Data.org and API-Football with rate limiting and local caching.
"""

import os
import json
import time
import logging
from pathlib import Path
from typing import Dict, Any, List, Optional
import requests

from football_predict.core.labeling import evaluate_goal_sequence
from football_predict.data.schemas import MatchRecord, MatchStats

logger = logging.getLogger(__name__)


class BaseFootballClient:
    """Base class for football data clients with caching and rate limiting."""

    def __init__(self, cache_dir: str = "data/cache"):
        self.cache_dir = Path(cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self.last_request_time = 0.0
        self.min_interval_sec = 6.0  # 10 calls per minute = 6s interval

    def _wait_for_rate_limit(self):
        elapsed = time.time() - self.last_request_time
        if elapsed < self.min_interval_sec:
            time.sleep(self.min_interval_sec - elapsed)
        self.last_request_time = time.time()

    def _get_cache_path(self, key: str) -> Path:
        safe_key = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in key)
        return self.cache_dir / f"{safe_key}.json"

    def _load_cache(self, key: str) -> Optional[Dict[str, Any]]:
        path = self._get_cache_path(key)
        if path.exists():
            try:
                with open(path, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                logger.warning(f"Failed to read cache {path}: {e}")
        return None

    def _save_cache(self, key: str, data: Dict[str, Any]):
        path = self._get_cache_path(key)
        try:
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
        except Exception as e:
            logger.warning(f"Failed to write cache {path}: {e}")


class FootballDataOrgClient(BaseFootballClient):
    """Client for Football-Data.org API v4."""

    def __init__(self, api_key: Optional[str] = None, cache_dir: str = "data/cache"):
        super().__init__(cache_dir=cache_dir)
        self.api_key = api_key or os.getenv("FOOTBALL_DATA_API_KEY", "")
        self.base_url = "https://api.football-data.org/v4"
        self.headers = {"X-Auth-Token": self.api_key} if self.api_key else {}

    def fetch_competition_matches(self, comp_code: str, season: int) -> List[MatchRecord]:
        cache_key = f"fd_matches_{comp_code}_{season}"
        cached = self._load_cache(cache_key)
        if cached:
            return [MatchRecord.from_dict(m) for m in cached]

        if not self.api_key:
            logger.info(f"No FOOTBALL_DATA_API_KEY provided; returning empty for {comp_code}")
            return []

        url = f"{self.base_url}/competitions/{comp_code}/matches?season={season}"
        self._wait_for_rate_limit()
        resp = requests.get(url, headers=self.headers, timeout=15)
        if resp.status_code != 200:
            logger.error(f"API request failed with {resp.status_code}: {resp.text}")
            return []

        raw_data = resp.json()
        matches: List[MatchRecord] = []
        for m in raw_data.get("matches", []):
            if m.get("status") != "FINISHED":
                continue
            match_id = str(m["id"])
            score_data = m.get("score", {}).get("fullTime", {})
            h_score = score_data.get("home", 0) or 0
            a_score = score_data.get("away", 0) or 0

            # Goals are extracted from match detail endpoint or parsed if available
            goals = []
            for g in m.get("goals", []):
                team_type = "home" if g.get("team", {}).get("id") == m["homeTeam"]["id"] else "away"
                goals.append({
                    "team": team_type,
                    "minute": g.get("minute", 0),
                    "extra_minute": g.get("extraTime", 0) or 0,
                    "order_idx": len(goals),
                    "scorer": g.get("scorer", {}).get("name"),
                    "is_own_goal": g.get("type") == "OWN",
                })

            label_res = evaluate_goal_sequence(goals)

            record = MatchRecord(
                match_id=match_id,
                league_id=comp_code,
                season=str(season),
                utc_date=m.get("utcDate", ""),
                home_team=m.get("homeTeam", {}).get("name", "Home"),
                away_team=m.get("awayTeam", {}).get("name", "Away"),
                competition_type="league",
                home_score=h_score,
                away_score=a_score,
                goals=goals,
                stats=None,
                target_no=label_res.target_no,
                three_in_a_row_occurred=label_res.three_in_a_row_occurred,
                max_home_streak=label_res.max_home_streak,
                max_away_streak=label_res.max_away_streak,
                streak_team=label_res.streak_team,
                streak_minute=label_res.streak_trigger_minute,
            )
            matches.append(record)

        self._save_cache(cache_key, [m.to_dict() for m in matches])
        return matches


class APIFootballClient(BaseFootballClient):
    """Client for API-Football (api-sports.io) API v3."""

    def __init__(self, api_key: Optional[str] = None, cache_dir: str = "data/cache"):
        super().__init__(cache_dir=cache_dir)
        self.api_key = api_key or os.getenv("API_FOOTBALL_KEY", "")
        self.base_url = "https://v3.football.api-sports.io"
        self.headers = {"x-apisports-key": self.api_key} if self.api_key else {}

    def fetch_fixtures_by_league(self, league_id: int, season: int) -> List[MatchRecord]:
        cache_key = f"api_football_{league_id}_{season}"
        cached = self._load_cache(cache_key)
        if cached:
            return [MatchRecord.from_dict(m) for m in cached]

        if not self.api_key:
            logger.info("No API_FOOTBALL_KEY provided; skipping remote fetch")
            return []

        url = f"{self.base_url}/fixtures?league={league_id}&season={season}&status=FT"
        self._wait_for_rate_limit()
        resp = requests.get(url, headers=self.headers, timeout=20)
        if resp.status_code != 200:
            logger.error(f"API-Football fetch failed: {resp.status_code} {resp.text}")
            return []

        data = resp.json().get("response", [])
        records: List[MatchRecord] = []
        for item in data:
            f = item.get("fixture", {})
            teams = item.get("teams", {})
            goals_summary = item.get("goals", {})
            events = item.get("events", [])

            home_id = teams.get("home", {}).get("id")
            home_name = teams.get("home", {}).get("name", "Home")
            away_name = teams.get("away", {}).get("name", "Away")

            goals = []
            for ev in events:
                if ev.get("type") == "Goal":
                    is_home = (ev.get("team", {}).get("id") == home_id)
                    time_info = ev.get("time", {})
                    goals.append({
                        "team": "home" if is_home else "away",
                        "minute": time_info.get("elapsed", 0),
                        "extra_minute": time_info.get("extra", 0) or 0,
                        "order_idx": len(goals),
                        "scorer": ev.get("player", {}).get("name"),
                        "is_own_goal": ev.get("detail") == "Own Goal",
                    })

            label_res = evaluate_goal_sequence(goals)

            rec = MatchRecord(
                match_id=str(f.get("id")),
                league_id=str(league_id),
                season=str(season),
                utc_date=f.get("date", ""),
                home_team=home_name,
                away_team=away_name,
                competition_type="league",
                home_score=int(goals_summary.get("home", 0) or 0),
                away_score=int(goals_summary.get("away", 0) or 0),
                goals=goals,
                target_no=label_res.target_no,
                three_in_a_row_occurred=label_res.three_in_a_row_occurred,
                max_home_streak=label_res.max_home_streak,
                max_away_streak=label_res.max_away_streak,
                streak_team=label_res.streak_team,
                streak_minute=label_res.streak_trigger_minute,
            )
            records.append(rec)

        self._save_cache(cache_key, [r.to_dict() for r in records])
        return records
