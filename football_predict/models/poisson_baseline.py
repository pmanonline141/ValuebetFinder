"""
Transparent Poisson Goal Baseline Model for 3-in-a-row football prediction.

Calculates match expected goals (lambda_home, lambda_away) using rolling attack and defense
ratings, and computes the probability that the match will NOT end with any team
scoring 3 goals in a row.
"""

from typing import Tuple, List, Dict, Any
import numpy as np
from scipy.stats import poisson


class PoissonGoalBaseline:
    def __init__(self, max_goals: int = 7, n_simulations: int = 1500, random_state: int = 42):
        self.max_goals = max_goals
        self.n_simulations = n_simulations
        self.rng = np.random.RandomState(random_state)
        # Precomputed cache for scoreline sequences: (h, a) -> prob_no_streak
        self._sequence_cache: Dict[Tuple[int, int], float] = {}

    def _simulate_sequence_no_streak_prob(self, h_goals: int, a_goals: int) -> float:
        """
        Given h home goals and a away goals, computes the probability that a random
        interleaving has no 3 consecutive goals by either team.
        """
        # If neither team has at least 3 goals, 3 in a row is impossible!
        if h_goals < 3 and a_goals < 3:
            return 1.0

        # If one team has 3+ goals and opponent has 0 goals, 3 in a row is certain!
        if (h_goals >= 3 and a_goals == 0) or (a_goals >= 3 and h_goals == 0):
            return 0.0

        pair = (h_goals, a_goals)
        if pair in self._sequence_cache:
            return self._sequence_cache[pair]

        # Combinatorial simulation
        total = h_goals + a_goals
        pool = np.array([1] * h_goals + [0] * a_goals)  # 1 for home, 0 for away
        no_streak_count = 0
        draws = 1000

        for _ in range(draws):
            self.rng.shuffle(pool)
            has_streak = False
            cur_team = pool[0]
            streak = 1
            for g in pool[1:]:
                if g == cur_team:
                    streak += 1
                    if streak >= 3:
                        has_streak = True
                        break
                else:
                    cur_team = g
                    streak = 1

            if not has_streak:
                no_streak_count += 1

        prob = no_streak_count / draws
        self._sequence_cache[pair] = prob
        return prob

    def predict_match_prob_no_streak(self, lambda_h: float, lambda_a: float) -> float:
        """
        Computes the expected probability of NO 3-in-a-row by integrating over the
        bivariate Poisson distribution of match goals:
        P(NO 3-in-a-row) = sum_{h, a} P(H=h) * P(A=a) * P(NO streak | h, a)
        """
        prob_no_streak = 0.0

        # Truncate at max_goals
        h_probs = [poisson.pmf(h, max(0.05, lambda_h)) for h in range(self.max_goals + 1)]
        a_probs = [poisson.pmf(a, max(0.05, lambda_a)) for a in range(self.max_goals + 1)]

        # Normalize truncated probabilities
        h_probs = np.array(h_probs) / sum(h_probs)
        a_probs = np.array(a_probs) / sum(a_probs)

        for h in range(self.max_goals + 1):
            for a in range(self.max_goals + 1):
                p_score = h_probs[h] * a_probs[a]
                p_no_given_ha = self._simulate_sequence_no_streak_prob(h, a)
                prob_no_streak += p_score * p_no_given_ha

        return float(np.clip(prob_no_streak, 0.01, 0.99))

    def fit(self, X: Any, y: Any = None):
        """No parameter fitting required for pure Poisson prior."""
        return self

    def predict_proba(self, X: np.ndarray, feature_names: List[str]) -> np.ndarray:
        """
        Computes probabilities from feature matrix containing lambda proxies.
        """
        # Find expected goal proxy columns if present, else estimate from strength
        h_idx = feature_names.index("home_att_strength_l10") if "home_att_strength_l10" in feature_names else None
        a_idx = feature_names.index("away_att_strength_l10") if "away_att_strength_l10" in feature_names else None

        probs = []
        for i in range(len(X)):
            h_att = X[i, h_idx] if h_idx is not None else 1.35
            a_att = X[i, a_idx] if a_idx is not None else 1.20

            lambda_h = h_att * 1.25
            lambda_a = a_att * 1.10
            p_no = self.predict_match_prob_no_streak(lambda_h, lambda_a)
            probs.append([1.0 - p_no, p_no])  # [P(YES), P(NO)]

        return np.array(probs)
