 // table-tennis/services/over-under-predictor.js  [UPGRADED v2.1]
// Improvements over v1:
//   • H2H win rate from match history (last 20 head-to-head games)
//   • Recent form (last 5 matches weighted more than lifetime win rate)
//   • Fixed composite score (gamesScore was calculated but never used)
//   • ELITE confidence tier added (was: LOW/MEDIUM/HIGH, now: +ELITE)
//   • Form momentum signal (on hot streak = boosts Over, cold streak = reduces)
//   • Narrative upgraded to include H2H and form context
//   • Filter: minimum compositeScore 55 before sending to Telegram
//
// Patch v2.1 (Volkov vs Troian post-mortem fixes):
//   FIX 1 — Form mismatch penalty now scales with streak severity (up to -20%)
//            v2: flat -5% regardless of streak length → missed 0-3 blowout
//   FIX 2 — Win rate "balanced" window tightened (0.38-0.62, gap < 10pp)
//            v2: 0.35-0.65 window called 49% vs 59% "balanced" — it isn't
//   FIX 3 — H2H dominance threshold lowered to 65% (was 70%), reduction raised
//            to 0.10 (was 0.06); also now triggers at 4+ meetings (was 5+)

import pool from "../db/client.js";
import { expectedScore } from "../utils/elo.js";

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Lifetime win rate + Elo for a player */
async function getPlayerStats(playerName) {
  try {
    const { rows } = await pool.query(
      `SELECT
         p.id,
         p.name,
         pr.rating_value,
         pr.games_played,
         COUNT(m.id)                                        AS total_matches,
         SUM(CASE WHEN m.winner_id = p.id THEN 1 ELSE 0 END) AS wins
       FROM players p
       LEFT JOIN player_ratings pr ON p.id = pr.player_id
         AND pr.effective_date = (
           SELECT MAX(effective_date)
           FROM player_ratings
           WHERE player_id = p.id AND games_played >= 5
         )
       LEFT JOIN matches m
         ON (m.player_a_id = p.id OR m.player_b_id = p.id)
         AND m.status = 'finished'
       WHERE p.name = $1
       GROUP BY p.id, p.name, pr.rating_value, pr.games_played`,
      [playerName],
    );

    if (rows.length === 0) return null;
    const row = rows[0];
    const total = parseInt(row.total_matches) || 0;
    const wins  = parseInt(row.wins)          || 0;

    return {
      id:           row.id,
      name:         row.name,
      rating:       parseFloat(row.rating_value) || 1500,
      gamesPlayed:  parseInt(row.games_played)   || 0,
      totalMatches: total,
      wins,
      winRate: total > 0 ? wins / total : 0.5,
    };
  } catch (_) {
    return null;
  }
}

/**
 * Recent form: last N finished matches for a player.
 * Returns { formWinRate, streak, lastN }
 *   formWinRate – win% over last N matches
 *   streak      – positive = winning streak, negative = losing streak
 *   lastN       – array of 1 (win) / 0 (loss), most recent first
 */
async function getRecentForm(playerId, n = 5) {
  try {
    const { rows } = await pool.query(
      `SELECT winner_id
       FROM matches
       WHERE (player_a_id = $1 OR player_b_id = $1)
         AND status = 'finished'
         AND winner_id IS NOT NULL
       ORDER BY scheduled_at DESC
       LIMIT $2`,
      [playerId, n],
    );

    if (rows.length === 0) return { formWinRate: 0.5, streak: 0, lastN: [] };

    const lastN  = rows.map((r) => (r.winner_id === playerId ? 1 : 0));
    const wins   = lastN.reduce((s, v) => s + v, 0);
    const formWinRate = wins / lastN.length;

    // Streak: count consecutive same results from the front
    let streak = 0;
    const first = lastN[0];
    for (const r of lastN) {
      if (r === first) streak++;
      else break;
    }
    if (first === 0) streak = -streak; // losing streak is negative

    return { formWinRate, streak, lastN };
  } catch (_) {
    return { formWinRate: 0.5, streak: 0, lastN: [] };
  }
}

/**
 * H2H: head-to-head record between two player IDs (last 20 meetings).
 * Returns { h2hWinsA, h2hWinsB, h2hTotal, h2hWinRateA }
 */
async function getH2H(playerIdA, playerIdB) {
  try {
    const { rows } = await pool.query(
      `SELECT winner_id
       FROM matches
       WHERE ((player_a_id = $1 AND player_b_id = $2)
           OR (player_a_id = $2 AND player_b_id = $1))
         AND status = 'finished'
         AND winner_id IS NOT NULL
       ORDER BY scheduled_at DESC
       LIMIT 20`,
      [playerIdA, playerIdB],
    );

    if (rows.length === 0)
      return { h2hWinsA: 0, h2hWinsB: 0, h2hTotal: 0, h2hWinRateA: 0.5 };

    const h2hWinsA = rows.filter((r) => r.winner_id === playerIdA).length;
    const h2hWinsB = rows.length - h2hWinsA;

    return {
      h2hWinsA,
      h2hWinsB,
      h2hTotal: rows.length,
      h2hWinRateA: h2hWinsA / rows.length,
    };
  } catch (_) {
    return { h2hWinsA: 0, h2hWinsB: 0, h2hTotal: 0, h2hWinRateA: 0.5 };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CORE PREDICTOR
// ─────────────────────────────────────────────────────────────────────────────
export async function predictOverUnder(
  ratingA, ratingB,
  gamesA,  gamesB,
  playerA, playerB,
) {
  const eloDiff    = Math.abs(ratingA - ratingB);
  const winProbFav = expectedScore(
    Math.max(ratingA, ratingB),
    Math.min(ratingA, ratingB),
  );
  const minGames = Math.min(gamesA, gamesB);

  // ── Fetch enriched stats ─────────────────────────────────────────────────
  const [statsA, statsB] = await Promise.all([
    getPlayerStats(playerA),
    getPlayerStats(playerB),
  ]);

  let winRateA    = 0.5, winRateB    = 0.5;
  let gamesA_real = 0,   gamesB_real = 0;
  let formA = { formWinRate: 0.5, streak: 0, lastN: [] };
  let formB = { formWinRate: 0.5, streak: 0, lastN: [] };
  let h2h   = { h2hWinsA: 0, h2hWinsB: 0, h2hTotal: 0, h2hWinRateA: 0.5 };

  if (statsA && statsA.totalMatches >= 3) {
    winRateA    = statsA.winRate;
    gamesA_real = statsA.totalMatches;
    formA       = await getRecentForm(statsA.id, 5);
  }
  if (statsB && statsB.totalMatches >= 3) {
    winRateB    = statsB.winRate;
    gamesB_real = statsB.totalMatches;
    formB       = await getRecentForm(statsB.id, 5);
  }
  if (statsA?.id && statsB?.id) {
    h2h = await getH2H(statsA.id, statsB.id);
  }

  // ── Balanced win-rate flag ───────────────────────────────────────────────
  // FIX 2: tightened from 0.35-0.65 to 0.38-0.62, AND added a gap cap of 10pp
  // Old logic called 48.7% vs 59.1% "balanced" — a 10.4pp gap is NOT balanced
  const winRateGap = Math.abs(winRateA - winRateB);
  const bothBalanced =
    statsA && statsB &&
    statsA.totalMatches >= 3 && statsB.totalMatches >= 3 &&
    winRateA >= 0.38 && winRateA <= 0.62 &&
    winRateB >= 0.38 && winRateB <= 0.62 &&
    winRateGap < 0.10; // NEW: both players must be within 10pp of each other
  const winRateGapFlag = bothBalanced;

  // ── Recent-form effective win rate (60% recent + 40% lifetime) ──────────
  const effWinRateA = 0.6 * formA.formWinRate + 0.4 * winRateA;
  const effWinRateB = 0.6 * formB.formWinRate + 0.4 * winRateB;

  // How close are the two players RIGHT NOW (form-adjusted)
  const formGap = Math.abs(effWinRateA - effWinRateB);
  const formBalanced = formGap < 0.15; // within 15 pp

  // ── H2H signal ──────────────────────────────────────────────────────────
  // FIX 3: threshold lowered 70% → 65%, reduction raised 0.06 → 0.10,
  //         minimum meetings lowered 5 → 4 (more sensitive to H2H patterns)
  // Dominant H2H = one player consistently beats the other → wins quickly
  let h2hDominanceFlag = false;
  let h2hDominanceReduction = 0;
  if (h2h.h2hTotal >= 4) {
    const dominance = Math.max(h2h.h2hWinRateA, 1 - h2h.h2hWinRateA);
    if (dominance >= 0.65) {
      h2hDominanceFlag      = true;
      // Scale reduction: 65% dominance = -0.07, 80%+ dominance = -0.12
      h2hDominanceReduction = Math.min(0.12, 0.07 + (dominance - 0.65) * 0.33);
    }
  }

  // ── Form momentum: hot streaks signal less competitive matches ───────────
  // FIX 1: penalty now scales with the severity of the streak mismatch.
  // Old code: flat -5% regardless of whether it was a 3-streak vs a 5-streak.
  // New code: -4% per streak length of the HOT player, capped at -20%.
  // Troian 5-streak vs Volkov 2-streak → 0.04 × 5 = -0.20 reduction
  // That alone drops 76% → 56% (borderline NO BET) — which was correct.
  //
  // Trigger: hot player ≥ 2 wins AND cold player ≤ -1 loss (more sensitive)
  // (old trigger required ≥3 hot AND ≤-3 cold — too strict, missed the match)
  const hotStreakA  = formA.streak >= 2;
  const coldStreakB = formB.streak <= -1;
  const hotStreakB  = formB.streak >= 2;
  const coldStreakA = formA.streak <= -1;
  const mismatchForm = (hotStreakA && coldStreakB) || (hotStreakB && coldStreakA);

  let formMismatchReduction = 0;
  if (mismatchForm) {
    // Use the longer of the two streaks as the severity driver
    const hotStreak = hotStreakA ? formA.streak : formB.streak;
    formMismatchReduction = Math.min(0.20, 0.04 * hotStreak);
  }

  // Both on winning streaks or both mixed → more likely to compete hard
  const bothHot   = formA.streak >= 2 && formB.streak >= 2;
  const formBoost = bothHot ? 0.04 : 0;

  // ── CONFIDENCE SCORING (0–4) ──────────────────────────────────────────────
  let confidenceScore = 0;

  // Games played (reliability of Elo)
  if      (minGames >= 50) confidenceScore += 3;
  else if (minGames >= 20) confidenceScore += 2;
  else if (minGames >= 10) confidenceScore += 1;

  // Win rate balance
  if (winRateGapFlag && minGames >= 10) confidenceScore += 1;

  // Form data available
  if (formA.lastN.length >= 3 && formB.lastN.length >= 3) confidenceScore += 1;

  // H2H data available
  if (h2h.h2hTotal >= 5) confidenceScore += 1;

  // Map to label
  let confidenceLevel;
  if      (confidenceScore >= 6) confidenceLevel = "ELITE";
  else if (confidenceScore >= 4) confidenceLevel = "HIGH";
  else if (confidenceScore >= 2) confidenceLevel = "MEDIUM";
  else                            confidenceLevel = "LOW";

  // ── OVER 3.5 SETS PROBABILITY ────────────────────────────────────────────
  // Base from Elo gap (same lookup as v1)
  let probOver35Sets;
  if      (eloDiff >= 400) probOver35Sets = 0.18;
  else if (eloDiff >= 300) probOver35Sets = 0.27;
  else if (eloDiff >= 200) probOver35Sets = 0.38;
  else if (eloDiff >= 150) probOver35Sets = 0.46;
  else if (eloDiff >= 100) probOver35Sets = 0.54;
  else if (eloDiff >= 50)  probOver35Sets = 0.60;
  else                      probOver35Sets = 0.65;

  // Adjustments
  if (winRateGapFlag)  probOver35Sets = Math.min(probOver35Sets + 0.08, 0.82);
  if (formBalanced)    probOver35Sets = Math.min(probOver35Sets + 0.04, 0.82);
  if (formBoost)       probOver35Sets = Math.min(probOver35Sets + formBoost, 0.82);
  probOver35Sets -= h2hDominanceReduction;
  probOver35Sets -= formMismatchReduction;

  if (minGames < 20)  probOver35Sets += 0.03;
  if (minGames > 200) probOver35Sets -= 0.03;

  probOver35Sets = Math.max(0.12, Math.min(0.82, probOver35Sets));
  const probUnder35Sets = 1 - probOver35Sets;

  // ── OVER 74.5 POINTS PROBABILITY ────────────────────────────────────────
  let probFiveSets;
  if      (eloDiff >= 300) probFiveSets = 0.05;
  else if (eloDiff >= 200) probFiveSets = 0.10;
  else if (eloDiff >= 100) probFiveSets = 0.18;
  else if (eloDiff >= 50)  probFiveSets = 0.25;
  else                      probFiveSets = 0.30;

  const probFourSets  = Math.max(0, probOver35Sets - probFiveSets);
  const probThreeSets = probUnder35Sets;

  const pOver745 =
    probThreeSets * 0.02 +
    probFourSets  * 0.35 +
    probFiveSets  * 0.90;

  let probOver745  = Math.max(0.05, Math.min(0.85, pOver745));
  const probUnder745 = 1 - probOver745;

  // ── RECOMMENDATIONS ──────────────────────────────────────────────────────
  let sets35Rec = "NO BET";
  let pts745Rec = "NO BET";

  if      (probOver35Sets  > 0.55) sets35Rec = "OVER 3.5 SETS";
  else if (probUnder35Sets > 0.60) sets35Rec = "UNDER 3.5 SETS";

  if (sets35Rec === "OVER 3.5 SETS") {
    pts745Rec = probOver745 > 0.50 ? "OVER 74.5 PTS"  : "NO BET";
  } else if (sets35Rec === "UNDER 3.5 SETS") {
    pts745Rec = probUnder745 > 0.60 ? "UNDER 74.5 PTS" : "NO BET";
  } else {
    if      (probOver745  > 0.55) pts745Rec = "OVER 74.5 PTS";
    else if (probUnder745 > 0.65) pts745Rec = "UNDER 74.5 PTS";
  }

  // Conflict resolution
  if (sets35Rec === "OVER 3.5 SETS"  && pts745Rec === "UNDER 74.5 PTS")
    pts745Rec = probOver745 > 0.40 ? "OVER 74.5 PTS" : "NO BET";
  if (sets35Rec === "UNDER 3.5 SETS" && pts745Rec === "OVER 74.5 PTS")
    pts745Rec = "NO BET";

  // ── ESTIMATED ODDS (display only) ────────────────────────────────────────
  const over35Odds   = eloDiff > 200 ? 2.5 : eloDiff > 100 ? 2.0 : 1.75;
  const under35Odds  = eloDiff > 200 ? 1.45 : eloDiff > 100 ? 1.75 : 2.0;
  const over745Odds  = 2.8;
  const under745Odds = 1.4;

  const edgeOver35   = (probOver35Sets  - 1 / over35Odds)   * 100;
  const edgeUnder35  = (probUnder35Sets - 1 / under35Odds)  * 100;
  const edgeOver745  = (probOver745     - 1 / over745Odds)  * 100;
  const edgeUnder745 = (probUnder745    - 1 / under745Odds) * 100;

  // ── NARRATIVE ────────────────────────────────────────────────────────────
  const formALabel = formA.streak >= 2
    ? `🔥 ${formA.streak}-game win streak`
    : formA.streak <= -2
    ? `❄️ ${Math.abs(formA.streak)}-game losing streak`
    : `form: ${(formA.formWinRate * 100).toFixed(0)}%`;

  const formBLabel = formB.streak >= 2
    ? `🔥 ${formB.streak}-game win streak`
    : formB.streak <= -2
    ? `❄️ ${Math.abs(formB.streak)}-game losing streak`
    : `form: ${(formB.formWinRate * 100).toFixed(0)}%`;

  const h2hLabel = h2h.h2hTotal >= 3
    ? `H2H: ${h2h.h2hWinsA}-${h2h.h2hWinsB} in last ${h2h.h2hTotal}`
    : "H2H: limited data";

  // Build warning flags for narrative
  const warnings = [];
  if (mismatchForm) {
    const hotPlayer = hotStreakA ? playerA : playerB;
    const hotLen    = hotStreakA ? formA.streak : formB.streak;
    warnings.push(`⚠️ Form mismatch: ${hotPlayer} on ${hotLen}-game streak`);
  }
  if (h2hDominanceFlag) {
    const domPlayer = h2h.h2hWinRateA >= 0.65 ? playerA : playerB;
    warnings.push(`⚠️ H2H dominated by ${domPlayer} (${Math.round(Math.max(h2h.h2hWinRateA, 1-h2h.h2hWinRateA)*100)}% in last ${h2h.h2hTotal})`);
  }
  if (winRateGap >= 0.10) {
    warnings.push(`⚠️ Win rate gap ${(winRateGap*100).toFixed(0)}pp — not truly balanced`);
  }

  let narrative = "";
  if (sets35Rec === "OVER 3.5 SETS") {
    narrative = winRateGapFlag
      ? `Both ~50% win rate + Elo gap ${eloDiff} — competitive, 4+ sets likely. ${h2hLabel}. A: ${formALabel}, B: ${formBLabel}.`
      : `Close Elo gap (${eloDiff}) suggests 4+ sets. ${h2hLabel}. A: ${formALabel}, B: ${formBLabel}.`;
  } else if (sets35Rec === "UNDER 3.5 SETS") {
    const reason = [
      eloDiff >= 150 ? `Elo gap ${eloDiff}` : null,
      h2hDominanceFlag ? "H2H dominance" : null,
      mismatchForm ? "form mismatch" : null,
    ].filter(Boolean).join(" + ");
    narrative = `${reason} — stronger player likely wins quickly. ${h2hLabel}.`;
  } else {
    narrative = `Mixed signals (Elo gap ${eloDiff}, ${h2hLabel}). No strong O/U edge.`;
  }

  // Append warnings to narrative
  if (warnings.length > 0) {
    narrative += ` ${warnings.join(" ")}`;
  }

  const winRateSignal = winRateGapFlag
    ? `⚖️ Balanced win rates (${(winRateA * 100).toFixed(0)}% vs ${(winRateB * 100).toFixed(0)}%) — OVER 3.5 sets favoured`
    : `Win rates: ${(winRateA * 100).toFixed(0)}% vs ${(winRateB * 100).toFixed(0)}%`;

  // ── MATCH WINNER PREDICTION ───────────────────────────────────────────────
  // Blended model: 40% Elo + 30% recent form + 20% lifetime win rate + 10% H2H
  // All components normalised to Player A's probability (0-1)

  // 1. Elo component (already calculated as winProbFav for the stronger player)
  const eloWinProbA = ratingA >= ratingB
    ? winProbFav        // winProbFav = P(stronger wins), A is stronger
    : 1 - winProbFav;   // A is weaker

  // 2. Recent form component
  const totalEffForm  = effWinRateA + effWinRateB;
  const formWinProbA  = totalEffForm > 0 ? effWinRateA / totalEffForm : 0.5;

  // 3. Lifetime win rate component
  const totalWinRate    = winRateA + winRateB;
  const lifetimeWinProbA = totalWinRate > 0 ? winRateA / totalWinRate : 0.5;

  // 4. H2H component (only if enough data, else 0.5)
  const h2hWinProbA = h2h.h2hTotal >= 4 ? h2h.h2hWinRateA : 0.5;

  // Blended winner probability for Player A
  const blendedWinProbA =
    eloWinProbA      * 0.40 +
    formWinProbA     * 0.30 +
    lifetimeWinProbA * 0.20 +
    h2hWinProbA      * 0.10;

  const blendedWinProbB = 1 - blendedWinProbA;

  // Determine predicted winner and confidence label
  const margin = Math.abs(blendedWinProbA - 0.5);
  let winnerConfidence;
  if      (margin >= 0.20) winnerConfidence = "STRONG";
  else if (margin >= 0.12) winnerConfidence = "MODERATE";
  else if (margin >= 0.06) winnerConfidence = "SLIGHT";
  else                      winnerConfidence = "TOSS-UP";

  const predictedWinner   = blendedWinProbA >= blendedWinProbB ? playerA : playerB;
  const predictedWinProb  = Math.max(blendedWinProbA, blendedWinProbB);
  const predictedLoserProb = 1 - predictedWinProb;

  // Winner prediction line for Telegram
  const winnerLine = winnerConfidence === "TOSS-UP"
    ? `🎲 Winner: TOSS-UP (${(blendedWinProbA*100).toFixed(0)}% vs ${(blendedWinProbB*100).toFixed(0)}%)`
    : `🏆 Predicted Winner: *${predictedWinner}* (${(predictedWinProb*100).toFixed(0)}%) — ${winnerConfidence}`;

  return {
    // Players
    playerA, playerB,
    ratingA: Math.round(ratingA),
    ratingB: Math.round(ratingB),
    eloDiff: Math.round(eloDiff),
    winProbFav: (winProbFav * 100).toFixed(1),

    // Win rates
    winRateA: (winRateA * 100).toFixed(1),
    winRateB: (winRateB * 100).toFixed(1),
    winRateSignal,
    winRateGapFlag,
    gamesA: gamesA_real,
    gamesB: gamesB_real,

    // Recent form
    formA: {
      winRate: (formA.formWinRate * 100).toFixed(0),
      streak:  formA.streak,
      label:   formALabel,
      lastN:   formA.lastN,
    },
    formB: {
      winRate: (formB.formWinRate * 100).toFixed(0),
      streak:  formB.streak,
      label:   formBLabel,
      lastN:   formB.lastN,
    },

    // H2H
    h2h: {
      winsA:   h2h.h2hWinsA,
      winsB:   h2h.h2hWinsB,
      total:   h2h.h2hTotal,
      winRateA: (h2h.h2hWinRateA * 100).toFixed(0),
      label:   h2hLabel,
      dominant: h2hDominanceFlag,
    },

    // Sets market
    sets: {
      market:      "Over/Under 3.5 Sets",
      probOver:    (probOver35Sets  * 100).toFixed(1),
      probUnder:   (probUnder35Sets * 100).toFixed(1),
      recommendation: sets35Rec,
      edgeOver:    edgeOver35.toFixed(1),
      edgeUnder:   edgeUnder35.toFixed(1),
      estOddsOver:  over35Odds,
      estOddsUnder: under35Odds,
    },

    // Points market
    points: {
      market:      "Over/Under 74.5 Points",
      probOver:    (probOver745  * 100).toFixed(1),
      probUnder:   (probUnder745 * 100).toFixed(1),
      recommendation: pts745Rec,
      edgeOver:    edgeOver745.toFixed(1),
      edgeUnder:   edgeUnder745.toFixed(1),
      estOddsOver:  over745Odds,
      estOddsUnder: under745Odds,
    },

    narrative,
    confidence:      confidenceLevel,
    confidenceScore,

    // Winner prediction
    winner: {
      predicted:    predictedWinner,
      probA:        (blendedWinProbA  * 100).toFixed(0),
      probB:        (blendedWinProbB  * 100).toFixed(0),
      confidence:   winnerConfidence,
      line:         winnerLine,
      // Breakdown for debugging
      components: {
        elo:      (eloWinProbA      * 100).toFixed(0),
        form:     (formWinProbA     * 100).toFixed(0),
        lifetime: (lifetimeWinProbA * 100).toFixed(0),
        h2h:      (h2hWinProbA      * 100).toFixed(0),
      },
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// BATCH GENERATOR
// ─────────────────────────────────────────────────────────────────────────────
export async function generateOverUnderPredictions(matches) {
  const ouPredictions = [];

  for (const match of matches) {
    try {
      const ou = await predictOverUnder(
        match.rating_a || 1500,
        match.rating_b || 1500,
        match.games_a  || 0,
        match.games_b  || 0,
        match.player_a,
        match.player_b,
      );

      const hasSetsBet   = ou.sets.recommendation   !== "NO BET";
      const hasPointsBet = ou.points.recommendation !== "NO BET" &&
                           ou.confidence !== "LOW";
      const isHighQuality = ou.winRateGapFlag || ou.eloDiff < 150;

      if ((hasSetsBet || hasPointsBet) && isHighQuality) {
        ouPredictions.push({
          ...ou,
          matchId:    match.id,
          tournament: match.tournament,
          scheduledAt: match.scheduled_at,
          externalId: match.external_id,
        });
      }
    } catch (_) {}
  }

  // ── COMPOSITE SCORING (FIXED — gamesScore now included) ─────────────────
  const scoredPredictions = ouPredictions.map((p) => {
    // 1. Confidence (0-1)
    const confVal =
      p.confidence === "ELITE"  ? 1.0 :
      p.confidence === "HIGH"   ? 0.75 :
      p.confidence === "MEDIUM" ? 0.5  : 0.25;

    // 2. Over 3.5 probability (0-1)
    const overProb = parseFloat(p.sets.probOver) / 100;

    // 3. Elo gap (smaller gap = more competitive = higher score)
    const eloGapScore = Math.max(0, 1 - p.eloDiff / 300);

    // 4. Win rate balance
    const balanceScore = p.winRateGapFlag ? 1 : 0;

    // 5. Games played (reliability) — WAS CALCULATED BUT NEVER USED IN V1
    const gamesScore = Math.min(1, (p.gamesA + p.gamesB) / 100);

    // 6. H2H data quality
    const h2hScore = p.h2h.total >= 10 ? 1 : p.h2h.total >= 5 ? 0.5 : 0;

    // 7. Form alignment (both players have similar form = more competitive)
    const formDiff = Math.abs(
      parseFloat(p.formA.winRate) - parseFloat(p.formB.winRate),
    );
    const formScore = Math.max(0, 1 - formDiff / 50);

    // ── Weighted composite (sums to 1.0) ──
    const compositeScore =
      confVal     * 0.25 +   // 25% — reliability
      overProb    * 0.25 +   // 25% — signal strength
      eloGapScore * 0.15 +   // 15% — competitiveness
      balanceScore * 0.15 +  // 15% — win rate balance
      gamesScore  * 0.10 +   // 10% — sample size (WAS MISSING IN V1)
      h2hScore    * 0.05 +   //  5% — H2H quality
      formScore   * 0.05;    //  5% — form alignment

    // ── Star rating ──
    let stars = 1;
    if      (compositeScore >= 0.80) stars = 5;
    else if (compositeScore >= 0.65) stars = 4;
    else if (compositeScore >= 0.50) stars = 3;
    else if (compositeScore >= 0.35) stars = 2;

    return { ...p, compositeScore: Math.round(compositeScore * 100), stars };
  });

  // Sort: stars first, then compositeScore
  scoredPredictions.sort((a, b) => {
    if (b.stars !== a.stars) return b.stars - a.stars;
    return b.compositeScore - a.compositeScore;
  });

  // ── QUALITY FILTER: only send score >= 55 to Telegram ───────────────────
  // (keeps your Telegram clean — removes weak signals)
  return scoredPredictions.filter((p) => p.compositeScore >= 55);
}

export default { predictOverUnder, generateOverUnderPredictions };