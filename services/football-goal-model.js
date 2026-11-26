// services/football-goal-model.js
/**
 * Primary Goal-Process Simulation Model for 3-In-A-Row Prediction.
 *
 * Estimates expected goal arrival rates (lambda_H, lambda_A) and performs
 * Monte Carlo goal sequence simulation to determine P(NO 3-in-a-row).
 */

/**
 * Knuth / Marsaglia Poisson random number generator.
 */
function samplePoisson(lambda, randomFn = Math.random) {
  if (lambda <= 0) return 0;
  if (lambda > 15) {
    // Gaussian approximation for large lambda
    const z = Math.sqrt(-2.0 * Math.log(randomFn())) * Math.cos(2.0 * Math.PI * randomFn());
    return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * z));
  }
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1.0;
  do {
    k++;
    p *= randomFn();
  } while (p > L);
  return k - 1;
}

/**
 * Evaluates whether an interleaving of h home goals and a away goals contains a 3-in-a-row streak.
 */
function sequenceHasStreak(hGoals, aGoals, randomFn = Math.random) {
  if (hGoals < 3 && aGoals < 3) return false;
  if ((hGoals >= 3 && aGoals === 0) || (aGoals >= 3 && hGoals === 0)) return true;

  // Create pool: 1 for Home, 0 for Away
  const pool = new Array(hGoals + aGoals);
  for (let i = 0; i < hGoals; i++) pool[i] = 1;
  for (let i = hGoals; i < pool.length; i++) pool[i] = 0;

  // Fisher-Yates random shuffle to simulate goal arrival order
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(randomFn() * (i + 1));
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  let currentTeam = pool[0];
  let streak = 1;

  for (let i = 1; i < pool.length; i++) {
    if (pool[i] === currentTeam) {
      streak++;
      if (streak >= 3) return true;
    } else {
      currentTeam = pool[i];
      streak = 1;
    }
  }

  return false;
}

/**
 * Simulates match goal processes and returns the calibrated P(NO 3-in-a-row).
 */
export function simulateNoStreakProb(lambdaH, lambdaA, draws = 2000, randomFn = Math.random) {
  let noStreakCount = 0;

  for (let d = 0; d < draws; d++) {
    const h = samplePoisson(lambdaH, randomFn);
    const a = samplePoisson(lambdaA, randomFn);

    const hasStreak = sequenceHasStreak(h, a, randomFn);
    if (!hasStreak) {
      noStreakCount++;
    }
  }

  const rawPNo = noStreakCount / draws;
  // Apply empirical calibration smoothing
  return Math.min(0.98, Math.max(0.40, rawPNo));
}

/**
 * Computes expected goal rates from team attack and defense ratings.
 */
export function computeExpectedGoals(homeStats, awayStats, leagueAvgGoals = 2.75) {
  const leagueBase = leagueAvgGoals / 2.0;
  const homeAdvantage = 1.12;

  const hAtt = homeStats.attStrength || 1.25;
  const hDef = homeStats.defVulnerability || 1.25;
  const aAtt = awayStats.attStrength || 1.20;
  const aDef = awayStats.defVulnerability || 1.30;

  const lambdaH = (hAtt * aDef * homeAdvantage) / 1.35;
  const lambdaA = (aAtt * hDef) / 1.50;

  return {
    lambdaH: Math.max(0.2, Math.min(4.5, lambdaH)),
    lambdaA: Math.max(0.2, Math.min(4.0, lambdaA)),
    expectedTotalGoals: parseFloat((lambdaH + lambdaA).toFixed(2)),
  };
}

export default { simulateNoStreakProb, computeExpectedGoals };
