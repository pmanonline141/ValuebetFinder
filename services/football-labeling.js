// services/football-labeling.js
/**
 * Exact "3-In-A-Row" football sequence labeling logic.
 *
 * Definition:
 * A "3-in-a-row" event occurs when one team scores three consecutive goals in the match
 * with no opponent goal between its 1st and 3rd of those goals.
 *
 * Target: Complement of this event:
 * - target_no = 1: NO 3-in-a-row occurred (neither team reached 3 consecutive unanswered goals).
 * - target_no = 0: YES, a 3-in-a-row occurred.
 *
 * Sorting:
 * 1. minute (elapsed)
 * 2. extra_minute (stoppage time)
 * 3. order_idx (sub-minute timeline order)
 *
 * Rules:
 * - Disallowed/VAR-cancelled goals are excluded.
 * - Penalty-shootout goals are excluded.
 * - Own goals count for the team that benefits (scored for).
 * - Matches with 2 or fewer total goals are mathematically guaranteed to be NO (target = 1).
 */

export function evaluateGoalSequence(goals = []) {
  if (!goals || goals.length === 0) {
    return {
      target_no: 1,
      three_in_a_row_occurred: false,
      max_home_streak: 0,
      max_away_streak: 0,
      streak_team: null,
      streak_minute: null,
      total_goals: 0,
      goal_sequence: [],
    };
  }

  // Filter out shootout goals and cancelled/disallowed goals
  const validGoals = goals.filter((g) => {
    if (!g) return false;
    const detail = String(g.detail || "").toLowerCase();
    const comments = String(g.comments || "").toLowerCase();
    if (detail.includes("missed") || detail.includes("cancelled") || detail.includes("var")) {
      return false;
    }
    if (comments.includes("shootout") || detail.includes("shootout")) {
      return false;
    }
    return true;
  });

  // Short-circuit: Matches with <= 2 total goals are mathematically NO 3-in-a-row
  if (validGoals.length <= 2) {
    let homeG = 0;
    let awayG = 0;
    const seq = [];
    for (const g of validGoals) {
      const team = String(g.team || "").toLowerCase();
      seq.push(team);
      if (team === "home") homeG++;
      else if (team === "away") awayG++;
    }
    return {
      target_no: 1,
      three_in_a_row_occurred: false,
      max_home_streak: homeG,
      max_away_streak: awayG,
      streak_team: null,
      streak_minute: null,
      total_goals: validGoals.length,
      goal_sequence: seq,
    };
  }

  // Parse and sort by (minute, extra_minute, order_idx)
  const parsed = validGoals.map((g, idx) => {
    let team = String(g.team || "").trim().toLowerCase();
    // If own goal, assign to the benefiting opponent team if specified
    if (g.is_own_goal || String(g.detail || "").toLowerCase().includes("own goal")) {
      if (g.benefiting_team) {
        team = String(g.benefiting_team).trim().toLowerCase();
      }
    }
    if (team !== "home" && team !== "away") {
      throw new Error(`Goal team must be 'home' or 'away', got: ${team}`);
    }

    return {
      team,
      minute: parseInt(g.minute || g.elapsed || 0, 10),
      extra_minute: parseInt(g.extra_minute || g.extra || 0, 10),
      order_idx: parseInt(g.order_idx ?? idx, 10),
      scorer: g.scorer || g.player?.name || null,
    };
  });

  parsed.sort((a, b) => {
    if (a.minute !== b.minute) return a.minute - b.minute;
    if (a.extra_minute !== b.extra_minute) return a.extra_minute - b.extra_minute;
    return a.order_idx - b.order_idx;
  });

  let currentTeam = null;
  let currentStreak = 0;
  let maxHomeStreak = 0;
  let maxAwayStreak = 0;
  let threeInARowOccurred = false;
  let streakTeam = null;
  let streakMinute = null;
  const sequence = [];

  for (const g of parsed) {
    sequence.push(g.team);

    if (g.team === currentTeam) {
      currentStreak += 1;
    } else {
      currentTeam = g.team;
      currentStreak = 1;
    }

    if (currentTeam === "home") {
      if (currentStreak > maxHomeStreak) maxHomeStreak = currentStreak;
    } else if (currentTeam === "away") {
      if (currentStreak > maxAwayStreak) maxAwayStreak = currentStreak;
    }

    if (currentStreak >= 3 && !threeInARowOccurred) {
      threeInARowOccurred = true;
      streakTeam = currentTeam;
      streakMinute = g.minute;
    }
  }

  return {
    target_no: threeInARowOccurred ? 0 : 1,
    three_in_a_row_occurred: threeInARowOccurred,
    max_home_streak: maxHomeStreak,
    max_away_streak: maxAwayStreak,
    streak_team: streakTeam,
    streak_minute: streakMinute,
    total_goals: parsed.length,
    goal_sequence: sequence,
  };
}

export default { evaluateGoalSequence };
