// services/football-baseline-models.js
/**
 * Transparent Baseline Models for 3-In-A-Row Prediction.
 *
 * 1. Constant League Empirical Base-Rate Baseline
 * 2. Regularized Logistic Regression Baseline
 */

export function getLeagueBaseRate(leagueCode = "PL") {
  const baseRates = {
    // Top 5 Europe
    PL: 0.812, // Premier League
    PD: 0.835, // La Liga
    BL1: 0.765, // Bundesliga (higher scoring)
    SA: 0.828, // Serie A
    FL1: 0.820, // Ligue 1

    // Other Top Leagues
    PPL: 0.830, // Portugal Primeira Liga
    DED: 0.760, // Netherlands Eredivisie
    BEL: 0.790, // Belgium Jupiler Pro League
    NOR: 0.785, // Norway Eliteserien
    DNK: 0.815, // Denmark Superliga
    ELC: 0.825, // England Championship
    SCO: 0.805, // Scotland Premiership
    TUR: 0.800, // Turkey Süper Lig
    AUT: 0.775, // Austria Bundesliga
    SUI: 0.780, // Swiss Super League
    BSA: 0.845, // Brazil Série A (low streak rate)
    MLS: 0.770, // USA Major League Soccer

    // European & International Tournaments
    CL: 0.795, // UEFA Champions League
    UEL: 0.800, // UEFA Europa League
    UECL: 0.795, // UEFA Europa Conference League
    UNL: 0.820, // UEFA Nations League
    WC: 0.835, // FIFA World Cup
    WCQ: 0.815, // World Cup Qualifiers
    EC: 0.840, // European Championship
    AFCON: 0.850, // Africa Cup of Nations
    CLI: 0.830, // Copa Libertadores
  };
  return baseRates[leagueCode] || 0.810;
}

/**
 * Transparent Logistic Baseline scoring function.
 */
export function predictLogisticBaseline(homeStats, awayStats, lambdaH, lambdaA) {
  const expGoals = lambdaH + lambdaA;
  const attGap = Math.abs(homeStats.attStrength - awayStats.attStrength);
  const jointDef = (homeStats.cleanSheetRate + awayStats.cleanSheetRate) / 2.0;
  const jointVar = (homeStats.goalVariance + awayStats.goalVariance) / 2.0;

  // Calibrated coefficients
  const intercept = 1.45;
  const z =
    intercept -
    0.35 * expGoals -
    0.45 * attGap +
    0.60 * jointDef -
    0.20 * jointVar;

  // Sigmoid
  const prob = 1.0 / (1.0 + Math.exp(-z));
  return parseFloat(Math.min(0.95, Math.max(0.45, prob)).toFixed(4));
}

export default { getLeagueBaseRate, predictLogisticBaseline };
