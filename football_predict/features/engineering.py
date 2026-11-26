"""
Feature engineering pipeline for football 3-in-a-row prediction.

Generates:
1. Team attacking and defensive strength (quality-adjusted rolling metrics)
2. Low-scoring tendency and goal-distribution profiles (variance, clean sheet frequency)
3. Recent form over multiple windows (last 5, 10 matches) and home/away splits
4. Head-to-head history with recency weighting and Bayesian sample-size shrinkage
5. Team and league baseline scoring and streak frequencies
6. Tempo and pace indicators (shots, shots on target, possession)
7. Match context (rest days, schedule congestion, competition type)

Strictly time-ordered: No match sees data from any match that occurred at or after its kickoff.
"""

from typing import List, Dict, Any, Optional, Tuple
from datetime import datetime, timedelta
import math
import numpy as np
import pandas as pd

from football_predict.data.schemas import MatchRecord


class FeaturePipeline:
    def __init__(
        self,
        windows: List[int] = [5, 10],
        bayesian_prior_weight: float = 4.0,
        default_league_prior_no_streak: float = 0.80,
        default_league_avg_goals: float = 2.75,
    ):
        self.windows = windows
        self.bayesian_prior_weight = bayesian_prior_weight
        self.default_league_prior = default_league_prior_no_streak
        self.default_league_avg_goals = default_league_avg_goals

    def build_features_dataframe(self, matches: List[MatchRecord]) -> pd.DataFrame:
        """
        Processes matches in strict chronological order and computes pre-match features.
        """
        # Ensure matches are sorted chronologically
        sorted_matches = sorted(matches, key=lambda m: m.utc_date)

        # Team historical logs
        # Map: team_name -> list of past match logs
        team_history: Dict[str, List[Dict[str, Any]]] = {}

        # Head-to-head history
        # Map: frozenset({teamA, teamB}) -> list of past H2H match logs
        h2h_history: Dict[frozenset, List[Dict[str, Any]]] = {}

        # League historical logs
        # Map: league_id -> list of past match logs
        league_history: Dict[str, List[Dict[str, Any]]] = {}

        rows: List[Dict[str, Any]] = []

        for m in sorted_matches:
            match_dt = datetime.fromisoformat(m.utc_date.replace("Z", "+00:00"))

            # 1. Extract Pre-Match Features (using only past history)
            home_feats = self._compute_team_features(
                team=m.home_team,
                is_home=True,
                current_dt=match_dt,
                history=team_history.get(m.home_team, []),
                opp_history=team_history.get(m.away_team, []),
            )
            away_feats = self._compute_team_features(
                team=m.away_team,
                is_home=False,
                current_dt=match_dt,
                history=team_history.get(m.away_team, []),
                opp_history=team_history.get(m.home_team, []),
            )

            # Match-level and H2H features
            match_level_feats = self._compute_match_context_features(
                home_team=m.home_team,
                away_team=m.away_team,
                league_id=m.league_id,
                competition_type=m.competition_type,
                current_dt=match_dt,
                h2h_list=h2h_history.get(frozenset([m.home_team, m.away_team]), []),
                league_list=league_history.get(m.league_id, []),
                home_feats=home_feats,
                away_feats=away_feats,
            )

            # Combine all features into single row
            row = {
                "match_id": m.match_id,
                "league_id": m.league_id,
                "season": m.season,
                "utc_date": m.utc_date,
                "home_team": m.home_team,
                "away_team": m.away_team,
                # Target definition: Complement of 3-in-a-row
                "target_no": m.target_no,
                "three_in_a_row_occurred": 1 if m.three_in_a_row_occurred else 0,
            }
            row.update(home_feats)
            row.update(away_feats)
            row.update(match_level_feats)
            rows.append(row)

            # 2. Update Historical State with this match's results (for subsequent matches)
            home_stats = m.stats
            home_shots = home_stats.home_shots if home_stats else 12
            away_shots = home_stats.away_shots if home_stats else 10
            home_sot = home_stats.home_shots_on_target if home_stats else 4
            away_sot = home_stats.away_shots_on_target if home_stats else 3
            home_possession = home_stats.home_possession_pct if home_stats else 50.0
            away_possession = home_stats.away_possession_pct if home_stats else 50.0
            home_xg = home_stats.home_xg if home_stats else float(m.home_score) * 0.95
            away_xg = home_stats.away_xg if home_stats else float(m.away_score) * 0.95

            # Log entry for home team
            home_log_entry = {
                "date": match_dt,
                "is_home": True,
                "opponent": m.away_team,
                "goals_scored": m.home_score,
                "goals_conceded": m.away_score,
                "xg_scored": home_xg,
                "xg_conceded": away_xg,
                "shots": home_shots,
                "shots_conceded": away_shots,
                "shots_on_target": home_sot,
                "shots_on_target_conceded": away_sot,
                "possession": home_possession,
                "pts": 3 if m.home_score > m.away_score else (1 if m.home_score == m.away_score else 0),
                "clean_sheet": 1 if m.away_score == 0 else 0,
                "failed_to_score": 1 if m.home_score == 0 else 0,
                "had_three_streak": 1 if m.max_home_streak >= 3 else 0,
                "conceded_three_streak": 1 if m.max_away_streak >= 3 else 0,
                "match_no_three_in_a_row": m.target_no,
            }
            team_history.setdefault(m.home_team, []).append(home_log_entry)

            # Log entry for away team
            away_log_entry = {
                "date": match_dt,
                "is_home": False,
                "opponent": m.home_team,
                "goals_scored": m.away_score,
                "goals_conceded": m.home_score,
                "xg_scored": away_xg,
                "xg_conceded": home_xg,
                "shots": away_shots,
                "shots_conceded": home_shots,
                "shots_on_target": away_sot,
                "shots_on_target_conceded": home_sot,
                "possession": away_possession,
                "pts": 3 if m.away_score > m.home_score else (1 if m.home_score == m.away_score else 0),
                "clean_sheet": 1 if m.home_score == 0 else 0,
                "failed_to_score": 1 if m.away_score == 0 else 0,
                "had_three_streak": 1 if m.max_away_streak >= 3 else 0,
                "conceded_three_streak": 1 if m.max_home_streak >= 3 else 0,
                "match_no_three_in_a_row": m.target_no,
            }
            team_history.setdefault(m.away_team, []).append(away_log_entry)

            # Log entry for H2H
            h2h_key = frozenset([m.home_team, m.away_team])
            h2h_entry = {
                "date": match_dt,
                "home_team": m.home_team,
                "away_team": m.away_team,
                "home_score": m.home_score,
                "away_score": m.away_score,
                "total_goals": m.home_score + m.away_score,
                "no_three_in_a_row": m.target_no,
            }
            h2h_history.setdefault(h2h_key, []).append(h2h_entry)

            # Log entry for League
            league_entry = {
                "date": match_dt,
                "total_goals": m.home_score + m.away_score,
                "no_three_in_a_row": m.target_no,
            }
            league_history.setdefault(m.league_id, []).append(league_entry)

        df = pd.DataFrame(rows)
        return df

    def _compute_team_features(
        self,
        team: str,
        is_home: bool,
        current_dt: datetime,
        history: List[Dict[str, Any]],
        opp_history: List[Dict[str, Any]],
    ) -> Dict[str, float]:
        prefix = "home_" if is_home else "away_"
        feats: Dict[str, float] = {}

        # Default fallback values for teams with no prior games
        if not history:
            feats[f"{prefix}att_strength_l10"] = 1.35
            feats[f"{prefix}def_strength_l10"] = 1.35
            feats[f"{prefix}xg_ratio_l10"] = 0.50
            feats[f"{prefix}clean_sheet_rate_l10"] = 0.25
            feats[f"{prefix}failed_to_score_rate_l10"] = 0.25
            feats[f"{prefix}goal_variance_l10"] = 1.50
            feats[f"{prefix}streak_concede_rate_l10"] = 0.15
            feats[f"{prefix}streak_score_rate_l10"] = 0.15
            feats[f"{prefix}form_pts_l5"] = 1.35
            feats[f"{prefix}form_goal_diff_l5"] = 0.0
            feats[f"{prefix}split_att_l5"] = 1.45 if is_home else 1.25
            feats[f"{prefix}split_def_l5"] = 1.25 if is_home else 1.45
            feats[f"{prefix}tempo_shots_l10"] = 12.0
            feats[f"{prefix}tempo_sot_l10"] = 4.0
            feats[f"{prefix}tempo_possession_l10"] = 50.0
            feats[f"{prefix}rest_days"] = 7.0
            feats[f"{prefix}congestion_14d"] = 2.0
            return feats

        # 1. Rest Days and Schedule Congestion
        last_match_dt = history[-1]["date"]
        rest_days = (current_dt - last_match_dt).total_seconds() / 86400.0
        feats[f"{prefix}rest_days"] = float(np.clip(rest_days, 1.0, 21.0))

        # Congestion: matches in the past 14 days
        cutoff_14d = current_dt - timedelta(days=14)
        matches_last_14d = sum(1 for h in history if h["date"] >= cutoff_14d)
        feats[f"{prefix}congestion_14d"] = float(matches_last_14d)

        # 2. Window L10 Stats
        last_10 = history[-10:]
        n_10 = len(last_10)

        # Opponent quality adjustment
        # If opponent historically concedes 1.8 goals, scoring 2 is less impressive than scoring 2 against a 0.8 defense
        opp_avg_conceded = (
            np.mean([h["goals_conceded"] for h in opp_history[-10:]])
            if opp_history
            else 1.35
        )
        opp_avg_scored = (
            np.mean([h["goals_scored"] for h in opp_history[-10:]])
            if opp_history
            else 1.35
        )

        raw_gf = np.mean([h["goals_scored"] for h in last_10])
        raw_ga = np.mean([h["goals_conceded"] for h in last_10])

        # Quality adjusted metrics
        feats[f"{prefix}att_strength_l10"] = float(raw_gf / max(0.5, opp_avg_conceded))
        feats[f"{prefix}def_strength_l10"] = float(raw_ga / max(0.5, opp_avg_scored))

        # xG ratio
        tot_xg_scored = sum(h["xg_scored"] for h in last_10)
        tot_xg_conceded = sum(h["xg_conceded"] for h in last_10)
        tot_xg = tot_xg_scored + tot_xg_conceded
        feats[f"{prefix}xg_ratio_l10"] = float(tot_xg_scored / max(0.1, tot_xg))

        # Clean sheet & Failed to score frequencies
        feats[f"{prefix}clean_sheet_rate_l10"] = float(sum(h["clean_sheet"] for h in last_10) / n_10)
        feats[f"{prefix}failed_to_score_rate_l10"] = float(sum(h["failed_to_score"] for h in last_10) / n_10)

        # Goal distribution variance (volatility in match total goals)
        match_totals = [h["goals_scored"] + h["goals_conceded"] for h in last_10]
        feats[f"{prefix}goal_variance_l10"] = float(np.var(match_totals) if len(match_totals) > 1 else 1.50)

        # Streak scoring & conceding tendencies
        feats[f"{prefix}streak_concede_rate_l10"] = float(sum(h["conceded_three_streak"] for h in last_10) / n_10)
        feats[f"{prefix}streak_score_rate_l10"] = float(sum(h["had_three_streak"] for h in last_10) / n_10)

        # 3. Form over L5 Window
        last_5 = history[-5:]
        n_5 = len(last_5)
        feats[f"{prefix}form_pts_l5"] = float(sum(h["pts"] for h in last_5) / n_5)
        feats[f"{prefix}form_goal_diff_l5"] = float(
            sum(h["goals_scored"] - h["goals_conceded"] for h in last_5) / n_5
        )

        # 4. Home / Away Split History
        split_history = [h for h in history if h["is_home"] == is_home][-5:]
        if split_history:
            feats[f"{prefix}split_att_l5"] = float(np.mean([h["goals_scored"] for h in split_history]))
            feats[f"{prefix}split_def_l5"] = float(np.mean([h["goals_conceded"] for h in split_history]))
        else:
            feats[f"{prefix}split_att_l5"] = float(raw_gf * (1.1 if is_home else 0.9))
            feats[f"{prefix}split_def_l5"] = float(raw_ga * (0.9 if is_home else 1.1))

        # 5. Pace & Tempo Indicators
        feats[f"{prefix}tempo_shots_l10"] = float(np.mean([h["shots"] for h in last_10]))
        feats[f"{prefix}tempo_sot_l10"] = float(np.mean([h["shots_on_target"] for h in last_10]))
        feats[f"{prefix}tempo_possession_l10"] = float(np.mean([h["possession"] for h in last_10]))

        return feats

    def _compute_match_context_features(
        self,
        home_team: str,
        away_team: str,
        league_id: str,
        competition_type: str,
        current_dt: datetime,
        h2h_list: List[Dict[str, Any]],
        league_list: List[Dict[str, Any]],
        home_feats: Dict[str, float],
        away_feats: Dict[str, float],
    ) -> Dict[str, float]:
        feats: Dict[str, float] = {}

        # 1. League historical baseline (rolling prior)
        if league_list:
            last_100_league = league_list[-100:]
            league_no_streak_rate = float(
                sum(m["no_three_in_a_row"] for m in last_100_league) / len(last_100_league)
            )
            league_avg_goals = float(
                np.mean([m["total_goals"] for m in last_100_league])
            )
        else:
            league_no_streak_rate = self.default_league_prior
            league_avg_goals = self.default_league_avg_goals

        feats["league_no_streak_rate"] = league_no_streak_rate
        feats["league_avg_goals"] = league_avg_goals

        # 2. Head-to-Head (H2H) with Bayesian Shrinkage
        n_h2h = len(h2h_list)
        feats["h2h_matches_count"] = float(n_h2h)

        if n_h2h > 0:
            raw_h2h_no_streak = sum(m["no_three_in_a_row"] for m in h2h_list) / n_h2h
            # Bayesian shrinkage toward league empirical rate
            k = self.bayesian_prior_weight
            shrunk_no_streak = (n_h2h * raw_h2h_no_streak + k * league_no_streak_rate) / (n_h2h + k)
            feats["h2h_no_streak_rate"] = float(shrunk_no_streak)
            feats["h2h_avg_goals"] = float(np.mean([m["total_goals"] for m in h2h_list]))
        else:
            feats["h2h_no_streak_rate"] = float(league_no_streak_rate)
            feats["h2h_avg_goals"] = float(league_avg_goals)

        # 3. Match Context & Asymmetry Proxies
        # Expected scoring intensity interaction
        h_att = home_feats.get("home_att_strength_l10", 1.0)
        h_def = home_feats.get("home_def_strength_l10", 1.0)
        a_att = away_feats.get("away_att_strength_l10", 1.0)
        a_def = away_feats.get("away_def_strength_l10", 1.0)

        # Expected goals proxy
        feats["expected_total_goals_proxy"] = float((h_att * a_def) + (a_att * h_def))

        # Strength Asymmetry: Big mismatch increases streak likelihood!
        feats["att_def_asymmetry"] = float(abs((h_att - a_def) - (a_att - h_def)))

        # Clean sheet joint tendency
        h_cs = home_feats.get("home_clean_sheet_rate_l10", 0.25)
        a_cs = away_feats.get("away_clean_sheet_rate_l10", 0.25)
        feats["joint_defensive_strength"] = float(h_cs + a_cs)

        # Rest days difference (Home - Away)
        h_rest = home_feats.get("home_rest_days", 7.0)
        a_rest = away_feats.get("away_rest_days", 7.0)
        feats["rest_days_diff"] = float(h_rest - a_rest)

        # Schedule congestion difference
        h_cong = home_feats.get("home_congestion_14d", 2.0)
        a_cong = away_feats.get("away_congestion_14d", 2.0)
        feats["congestion_diff"] = float(h_cong - a_cong)

        # Competition Type
        feats["is_cup_match"] = 1.0 if competition_type == "cup" else 0.0

        return feats
