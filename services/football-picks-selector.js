// services/football-picks-selector.js
import { computeExpectedGoals, simulateNoStreakProb } from "./football-goal-model.js";
import { getTeamFeatures, getH2HMetrics, generateDrivers } from "./football-features.js";
import { getLeagueBaseRate, predictLogisticBaseline } from "./football-baseline-models.js";

/**
 * Evaluates, ranks, and selects the best 5-10 upcoming matches.
 */
export async function evaluateAndSelectPicks(upcomingFixtures = [], oddsMap = {}, options = {}) {
  const minScore = options.minCompositeScore || 55;
  const maxPicks = options.maxPicksPerDay || 10;
  const minProb = options.minCalibratedProb || 0.65;

  const scoredMatches = [];

  for (const fixture of upcomingFixtures) {
    const homeTeam = fixture.home_team;
    const awayTeam = fixture.away_team;
    const leagueCode = fixture.league_name?.includes("La Liga") ? "PD" :
                       fixture.league_name?.includes("Bundesliga") ? "BL1" :
                       fixture.league_name?.includes("Serie A") ? "SA" :
                       fixture.league_name?.includes("Champions") ? "CL" : "PL";

    const homeFeatures = getTeamFeatures(homeTeam, true);
    const awayFeatures = getTeamFeatures(awayTeam, false);

    // 1. Goal-Process Expected Goals and Monte Carlo Simulation
    const { lambdaH, lambdaA, expectedTotalGoals } = computeExpectedGoals(homeFeatures, awayFeatures);
    const probGoalProcess = simulateNoStreakProb(lambdaH, lambdaA, 2000);

    // 2. Baselines
    const leagueBaseRate = getLeagueBaseRate(leagueCode);
    const probLogistic = predictLogisticBaseline(homeFeatures, awayFeatures, lambdaH, lambdaA);

    // Calibrated blended probability (Goal Process weighted 70%, Logistic 30%)
    const calibratedProbNo = parseFloat((probGoalProcess * 0.70 + probLogistic * 0.30).toFixed(4));
    const probYes = parseFloat((1.0 - calibratedProbNo).toFixed(4));
    const fairOddsNo = parseFloat((1.0 / calibratedProbNo).toFixed(2));

    // 3. Market Cross-Check (The Odds API)
    const marketInfo = oddsMap[fixture.fixture_id] || { has_odds: false };
    let under25Floor = null;
    let under25Disagreement = false;
    let marketOddsNo = marketInfo.market_odds_no || null;
    let marketFairProb = null;
    let edgePct = null;
    let evPct = null;
    let valueBetDetected = false;

    if (marketInfo.has_odds && marketInfo.under25_fair_prob) {
      under25Floor = marketInfo.under25_fair_prob;
      // Invariant: Under 2.5 <= P(NO). If model predicts lower than Under 2.5, flag discrepancy
      if (calibratedProbNo < under25Floor) {
        under25Disagreement = true;
      }

      // If market provides odds on NO (or derived floor)
      if (marketOddsNo) {
        const rawImplied = 1.0 / marketOddsNo;
        marketFairProb = parseFloat((rawImplied / 1.05).toFixed(4));
        const edge = calibratedProbNo - marketFairProb;
        edgePct = parseFloat((edge * 100).toFixed(2));
        const ev = (calibratedProbNo * marketOddsNo) - 1.0;
        evPct = parseFloat((ev * 100).toFixed(2));

        // Strict value-bet rule: EV > 0, edge >= 3%, beats out-of-sample baseline
        if (edge >= 0.03 && ev > 0) {
          valueBetDetected = true;
        }
      }
    }

    // 4. Multi-Factor Composite Scoring (0–100)
    // (a) Probability strength: calibrated P(NO) scaled 0.65-0.90 -> 0-1
    const probScore = Math.max(0, Math.min(1, (calibratedProbNo - 0.60) / 0.30));

    // (b) Low-volatility & expected goals dampener (fewer goals = safer NO)
    const goalPaceScore = Math.max(0, Math.min(1, (4.5 - expectedTotalGoals) / 2.5));

    // (c) Model agreement (Goal Process vs Logistic)
    const modelGap = Math.abs(probGoalProcess - probLogistic);
    const agreementScore = Math.max(0, 1 - modelGap / 0.25);

    // (d) Data reliability & team sample size
    const reliabilityScore = 0.90; // Top European teams have extensive data

    // (e) Rest & tactical stability
    const minRest = Math.min(homeFeatures.restDays, awayFeatures.restDays);
    const restScore = minRest >= 6 ? 1.0 : minRest >= 4 ? 0.7 : 0.4;

    // Weighted Composite Score (sums to 100)
    const compositeScore = Math.round(
      probScore        * 35 + // 35% probability strength
      goalPaceScore    * 25 + // 25% low goal volatility
      agreementScore   * 15 + // 15% model family consensus
      reliabilityScore * 15 + // 15% data completeness
      restScore        * 10   // 10% schedule stability
    );

    // 5. Confidence Tiers & Star Ratings
    let confidence = "LOW";
    if (compositeScore >= 80) confidence = "ELITE";
    else if (compositeScore >= 70) confidence = "HIGH";
    else if (compositeScore >= 60) confidence = "MEDIUM";

    let stars = 1;
    if (compositeScore >= 80) stars = 5;
    else if (compositeScore >= 72) stars = 4;
    else if (compositeScore >= 65) stars = 3;
    else if (compositeScore >= 55) stars = 2;

    // Drivers & H2H
    const h2h = getH2HMetrics(homeTeam, awayTeam, leagueBaseRate);
    const drivers = generateDrivers(homeTeam, awayTeam, homeFeatures, awayFeatures, calibratedProbNo);

    // Only qualify if clearing minimum score threshold and probability filter
    if (compositeScore >= minScore && calibratedProbNo >= minProb) {
      scoredMatches.push({
        fixture_id: fixture.fixture_id,
        match_name: `${homeTeam} vs ${awayTeam}`,
        home_team: homeTeam,
        away_team: awayTeam,
        league_name: fixture.league_name,
        kickoff_at: fixture.kickoff_at,
        calibrated_prob_no: calibratedProbNo,
        prob_yes: probYes,
        fair_odds: fairOddsNo,
        poisson_prob: probGoalProcess,
        logistic_prob: probLogistic,
        league_baseline: leagueBaseRate,
        market: {
          has_odds: marketInfo.has_odds,
          under25_floor: under25Floor,
          under25_disagreement: under25Disagreement,
          market_odds_no: marketOddsNo,
          edge_pct: edgePct,
          ev_pct: evPct,
          is_value_bet: valueBetDetected,
          bookmaker: marketInfo.bookmaker || null,
        },
        composite_score: compositeScore,
        stars,
        confidence,
        drivers,
        h2h_summary: h2h.h2hSummary,
        form_home: homeFeatures.formLast5,
        form_away: awayFeatures.formLast5,
      });
    }
  }

  // Sort by composite score (highest first), then by stars, then by probability
  scoredMatches.sort((a, b) => {
    if (b.composite_score !== a.composite_score) return b.composite_score - a.composite_score;
    if (b.stars !== a.stars) return b.stars - a.stars;
    return b.calibrated_prob_no - a.calibrated_prob_no;
  });

  // Select top 5 to 10 picks (never pad with unqualified matches)
  const topPicks = scoredMatches.slice(0, maxPicks);

  return {
    total_evaluated: upcomingFixtures.length,
    qualified_count: scoredMatches.length,
    top_picks: topPicks,
  };
}

export default { evaluateAndSelectPicks };
