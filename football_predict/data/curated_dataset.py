"""
Curated historical football dataset generator.
Generates multi-season, realistic match histories with goal sequences and match stats
for training and evaluating models without requiring external paid API keys.
"""

import json
from pathlib import Path
from datetime import datetime, timedelta
import random
import numpy as np
from typing import List, Dict, Any

from football_predict.core.labeling import evaluate_goal_sequence
from football_predict.data.schemas import MatchRecord, MatchStats

# Real team pools with baseline strength ratings (attack, defense)
LEAGUE_TEAMS = {
    "PL": {
        "name": "Premier League",
        "teams": [
            ("Manchester City", 2.3, 0.8),
            ("Arsenal", 2.1, 0.85),
            ("Liverpool", 2.2, 0.9),
            ("Aston Villa", 1.8, 1.3),
            ("Tottenham", 1.9, 1.4),
            ("Chelsea", 1.8, 1.35),
            ("Newcastle", 1.7, 1.2),
            ("Manchester United", 1.5, 1.4),
            ("West Ham", 1.4, 1.6),
            ("Brighton", 1.6, 1.5),
            ("Bournemouth", 1.4, 1.6),
            ("Crystal Palace", 1.3, 1.3),
            ("Wolves", 1.2, 1.5),
            ("Fulham", 1.3, 1.4),
            ("Everton", 1.1, 1.25),
            ("Brentford", 1.4, 1.6),
            ("Nottingham Forest", 1.2, 1.5),
            ("Leicester City", 1.2, 1.7),
            ("Southampton", 1.0, 1.8),
            ("Ipswich Town", 1.0, 1.9),
        ],
    },
    "PD": {
        "name": "La Liga",
        "teams": [
            ("Real Madrid", 2.2, 0.75),
            ("Barcelona", 2.3, 0.9),
            ("Atletico Madrid", 1.8, 0.8),
            ("Athletic Club", 1.6, 1.0),
            ("Real Sociedad", 1.4, 1.0),
            ("Real Betis", 1.4, 1.2),
            ("Villarreal", 1.7, 1.5),
            ("Valencia", 1.2, 1.3),
            ("Sevilla", 1.3, 1.4),
            ("Girona", 1.9, 1.3),
            ("Osasuna", 1.2, 1.3),
            ("Getafe", 0.9, 1.1),
            ("Celta Vigo", 1.3, 1.5),
            ("Mallorca", 1.0, 1.1),
            ("Rayo Vallecano", 1.1, 1.3),
            ("Las Palmas", 1.0, 1.3),
            ("Alaves", 1.0, 1.2),
            ("Leganes", 0.9, 1.3),
            ("Valladolid", 0.8, 1.7),
            ("Espanyol", 1.0, 1.5),
        ],
    },
    "BL1": {
        "name": "Bundesliga",
        "teams": [
            ("Bayern Munich", 2.6, 0.9),
            ("Bayer Leverkusen", 2.4, 0.85),
            ("Borussia Dortmund", 2.1, 1.3),
            ("RB Leipzig", 2.1, 1.1),
            ("Eintracht Frankfurt", 1.8, 1.5),
            ("VfB Stuttgart", 2.0, 1.2),
            ("Hoffenheim", 1.7, 1.8),
            ("Freiburg", 1.4, 1.4),
            ("Wolfsburg", 1.4, 1.5),
            ("Augsburg", 1.3, 1.6),
            ("Borussia Monchengladbach", 1.5, 1.7),
            ("Werder Bremen", 1.4, 1.6),
            ("FC Heidenheim", 1.3, 1.6),
            ("Union Berlin", 1.0, 1.3),
            ("Mainz 05", 1.2, 1.5),
            ("VfL Bochum", 1.1, 1.9),
            ("FC St. Pauli", 0.9, 1.4),
            ("Holstein Kiel", 1.1, 2.0),
        ],
    },
}


def simulate_match_goals(
    home_att: float,
    home_def: float,
    away_att: float,
    away_def: float,
    home_adv: float = 1.15,
) -> tuple[int, int, List[Dict[str, Any]], MatchStats]:
    """
    Simulates a match with realistic goal timing using Poisson-distributed event intensities.
    Returns: (home_goals, away_goals, list_of_goal_events, match_stats)
    """
    # Expected goals
    lambda_h = (home_att * away_def * home_adv) / 1.4
    lambda_a = (away_att * home_def) / 1.6

    home_goals = np.random.poisson(lambda_h)
    away_goals = np.random.poisson(lambda_a)

    goals = []
    # Generate random minutes for home goals
    for _ in range(home_goals):
        minute = random.randint(1, 90)
        extra = random.randint(1, 4) if minute in (45, 90) and random.random() < 0.3 else 0
        goals.append({
            "team": "home",
            "minute": minute,
            "extra_minute": extra,
            "order_idx": 0,
            "scorer": "Home Player",
            "is_own_goal": False,
        })

    # Generate random minutes for away goals
    for _ in range(away_goals):
        minute = random.randint(1, 90)
        extra = random.randint(1, 4) if minute in (45, 90) and random.random() < 0.3 else 0
        goals.append({
            "team": "away",
            "minute": minute,
            "extra_minute": extra,
            "order_idx": 0,
            "scorer": "Away Player",
            "is_own_goal": False,
        })

    # Sort and assign sequential order_idx
    goals.sort(key=lambda g: (g["minute"], g["extra_minute"], random.random()))
    for idx, g in enumerate(goals):
        g["order_idx"] = idx

    # Synthetic tempo stats
    home_shots = max(home_goals, int(np.random.normal(lambda_h * 5.5, 3.0)))
    away_shots = max(away_goals, int(np.random.normal(lambda_a * 5.0, 3.0)))
    home_sot = min(home_shots, max(home_goals, int(home_shots * random.uniform(0.3, 0.45))))
    away_sot = min(away_shots, max(away_goals, int(away_shots * random.uniform(0.3, 0.45))))

    possession_h = round(np.clip(np.random.normal(50 + (home_att - away_att) * 8, 8), 30, 70), 1)
    possession_a = round(100.0 - possession_h, 1)

    stats = MatchStats(
        home_shots=home_shots,
        away_shots=away_shots,
        home_shots_on_target=home_sot,
        away_shots_on_target=away_sot,
        home_possession_pct=possession_h,
        away_possession_pct=possession_a,
        home_xg=round(float(lambda_h) * random.uniform(0.85, 1.15), 2),
        away_xg=round(float(lambda_a) * random.uniform(0.85, 1.15), 2),
        home_corners=max(0, int(np.random.normal(5.5, 2.5))),
        away_corners=max(0, int(np.random.normal(4.2, 2.0))),
        home_fouls=max(2, int(np.random.normal(11.0, 3.0))),
        away_fouls=max(2, int(np.random.normal(12.0, 3.0))),
    )

    return home_goals, away_goals, goals, stats


def generate_curated_dataset(
    output_path: str = "data/curated_matches.json",
    seed: int = 42,
) -> List[MatchRecord]:
    """
    Generates four full seasons (2022/23, 2023/24, 2024/25, 2025/26) across top leagues.
    Total sample size: ~3,500+ matches with exact goal timelines and labels.
    """
    random.seed(seed)
    np.random.seed(seed)

    seasons = [
        ("2022-2023", datetime(2022, 8, 12), datetime(2023, 5, 28)),
        ("2023-2024", datetime(2023, 8, 11), datetime(2024, 5, 26)),
        ("2024-2025", datetime(2024, 8, 16), datetime(2025, 5, 25)),
        ("2025-2026", datetime(2025, 8, 15), datetime(2026, 5, 24)),
    ]

    all_matches: List[MatchRecord] = []
    match_counter = 100000

    for league_id, league_info in LEAGUE_TEAMS.items():
        team_list = league_info["teams"]
        team_dict = {name: (att, de) for name, att, de in team_list}
        names = [t[0] for t in team_list]
        n_teams = len(names)

        for season_name, season_start, season_end in seasons:
            # Round-robin pairings (each pair plays home and away)
            fixtures = []
            for i in range(n_teams):
                for j in range(n_teams):
                    if i != j:
                        fixtures.append((names[i], names[j]))

            random.shuffle(fixtures)
            total_days = (season_end - season_start).days
            day_step = total_days / max(1, len(fixtures) / (n_teams // 2))

            current_dt = season_start
            for idx, (home, away) in enumerate(fixtures):
                match_counter += 1
                match_id = f"{league_id}_{match_counter}"
                
                # Advance date gradually to mimic weekend/midweek fixtures
                current_dt += timedelta(days=random.choice([0, 0, 1, 2, 3]))
                if current_dt > season_end:
                    current_dt = season_end - timedelta(days=random.randint(1, 10))

                kickoff_time = current_dt.replace(
                    hour=random.choice([12, 14, 16, 17, 19, 20]),
                    minute=random.choice([0, 30, 45]),
                    second=0,
                )
                utc_date = kickoff_time.strftime("%Y-%m-%dT%H:%M:%SZ")

                h_att, h_def = team_dict[home]
                a_att, a_def = team_dict[away]

                h_goals, a_goals, goals, stats = simulate_match_goals(
                    home_att=h_att,
                    home_def=h_def,
                    away_att=a_att,
                    away_def=a_def,
                )

                label_res = evaluate_goal_sequence(goals)

                record = MatchRecord(
                    match_id=match_id,
                    league_id=league_id,
                    season=season_name,
                    utc_date=utc_date,
                    home_team=home,
                    away_team=away,
                    competition_type="league",
                    home_score=h_goals,
                    away_score=a_goals,
                    goals=goals,
                    stats=stats,
                    target_no=label_res.target_no,
                    three_in_a_row_occurred=label_res.three_in_a_row_occurred,
                    max_home_streak=label_res.max_home_streak,
                    max_away_streak=label_res.max_away_streak,
                    streak_team=label_res.streak_team,
                    streak_minute=label_res.streak_trigger_minute,
                )
                all_matches.append(record)

    # Sort strictly chronologically by utc_date to guarantee temporal integrity
    all_matches.sort(key=lambda m: m.utc_date)

    out_file = Path(output_path)
    out_file.parent.mkdir(parents=True, exist_ok=True)
    with open(out_file, "w", encoding="utf-8") as f:
        json.dump([m.to_dict() for m in all_matches], f, indent=2)

    return all_matches


if __name__ == "__main__":
    matches = generate_curated_dataset()
    no_streak_count = sum(1 for m in matches if m.target_no == 1)
    yes_streak_count = sum(1 for m in matches if m.target_no == 0)
    print(f"Generated {len(matches)} matches.")
    print(f"NO 3-in-a-row count: {no_streak_count} ({no_streak_count / len(matches):.1%})")
    print(f"YES 3-in-a-row count: {yes_streak_count} ({yes_streak_count / len(matches):.1%})")
