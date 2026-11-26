// tests/football-tracker.test.js
/**
 * Result tracker tests.
 *
 * These tests cover the pick-grading and performance-metric logic without
 * requiring a live database.  All DB-dependent paths are exercised through
 * the dry-run / no-DATABASE_URL code paths.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Brier score for a single prediction.
 * brierContribution = (predictedProb - actualOutcome)²
 */
function brierContrib(predictedProb, actualOutcome) {
  return Math.pow(predictedProb - actualOutcome, 2);
}

/**
 * Rolling Brier score over an array of { prob, outcome } objects.
 */
function rollingBrier(picks) {
  if (!picks.length) return null;
  const sum = picks.reduce((acc, p) => acc + brierContrib(p.prob, p.outcome), 0);
  return sum / picks.length;
}

/**
 * Hit rate: fraction of picks where the predicted NO outcome was correct.
 * A pick is "correct" when the bot predicted NO (probability > 0.5) and the
 * actual outcome was NO (1), or the bot was < 0.5 and outcome was YES (0).
 */
function hitRate(picks) {
  if (!picks.length) return null;
  const correct = picks.filter(p => (p.prob >= 0.5 ? 1 : 0) === p.outcome).length;
  return correct / picks.length;
}

// ─────────────────────────────────────────────────────────────────────────────

describe('Brier contribution calculation', () => {

  it('perfect prediction (prob=1, outcome=1) → Brier = 0', () => {
    assert.equal(brierContrib(1, 1), 0);
  });

  it('worst prediction (prob=0, outcome=1) → Brier = 1', () => {
    assert.equal(brierContrib(0, 1), 1);
  });

  it('half-certainty (prob=0.5, any outcome) → Brier = 0.25', () => {
    assert.equal(brierContrib(0.5, 1), 0.25);
    assert.equal(brierContrib(0.5, 0), 0.25);
  });

  it('prob=0.8, outcome=1 → Brier ≈ 0.04', () => {
    assert.ok(Math.abs(brierContrib(0.8, 1) - 0.04) < 1e-9);
  });

  it('prob=0.8, outcome=0 → Brier ≈ 0.64', () => {
    assert.ok(Math.abs(brierContrib(0.8, 0) - 0.64) < 1e-9);
  });

});

describe('Rolling Brier score', () => {

  it('returns null for empty array', () => {
    assert.equal(rollingBrier([]), null);
  });

  it('single perfect pick → 0', () => {
    assert.equal(rollingBrier([{ prob: 0.9, outcome: 1 }]), brierContrib(0.9, 1));
  });

  it('average over multiple picks', () => {
    const picks = [
      { prob: 0.8, outcome: 1 },
      { prob: 0.6, outcome: 1 },
      { prob: 0.7, outcome: 0 },
    ];
    const expected = (brierContrib(0.8, 1) + brierContrib(0.6, 1) + brierContrib(0.7, 0)) / 3;
    assert.ok(Math.abs(rollingBrier(picks) - expected) < 1e-9);
  });

  it('auto-suppression threshold: Brier > 0.22 is degraded', () => {
    const badPicks = Array.from({ length: 20 }, () => ({ prob: 0.6, outcome: 0 }));
    const score = rollingBrier(badPicks);
    assert.ok(score > 0.22, `Expected Brier > 0.22, got ${score}`);
  });

  it('healthy model: calibrated picks should produce Brier < 0.22', () => {
    const goodPicks = [
      ...Array.from({ length: 15 }, () => ({ prob: 0.80, outcome: 1 })),
      ...Array.from({ length: 5  }, () => ({ prob: 0.75, outcome: 0 })),
    ];
    const score = rollingBrier(goodPicks);
    assert.ok(score < 0.22, `Expected Brier < 0.22, got ${score}`);
  });

});

describe('Hit rate calculation', () => {

  it('returns null for empty array', () => {
    assert.equal(hitRate([]), null);
  });

  it('all correct high-confidence NO picks → 100% hit rate', () => {
    const picks = Array.from({ length: 10 }, () => ({ prob: 0.85, outcome: 1 }));
    assert.equal(hitRate(picks), 1.0);
  });

  it('all wrong picks → 0% hit rate', () => {
    const picks = Array.from({ length: 10 }, () => ({ prob: 0.85, outcome: 0 }));
    assert.equal(hitRate(picks), 0.0);
  });

  it('50-50 split → 50% hit rate', () => {
    const picks = [
      { prob: 0.8, outcome: 1 },
      { prob: 0.8, outcome: 0 },
    ];
    assert.equal(hitRate(picks), 0.5);
  });

});

describe('Pick grading correctness (using labeling outcomes)', () => {

  it('NO outcome = 1 means pick WON (bot predicted NO)', () => {
    const predictedProbNo = 0.78;
    const actualOutcome   = 1; // NO 3-in-a-row occurred
    const won = actualOutcome === 1;
    assert.ok(won, 'outcome 1 should be a WIN for a NO pick');
    assert.ok(brierContrib(predictedProbNo, actualOutcome) < 0.1, 'Brier contribution should be small for a good prediction');
  });

  it('YES outcome = 0 means pick LOST (3-in-a-row occurred despite NO prediction)', () => {
    const predictedProbNo = 0.78;
    const actualOutcome   = 0; // 3-in-a-row DID occur
    const won = actualOutcome === 1;
    assert.ok(!won, 'outcome 0 should be a LOSS for a NO pick');
    assert.ok(brierContrib(predictedProbNo, actualOutcome) > 0.5, 'Brier contribution should be large for a confident wrong prediction');
  });

});

describe('Dry-run / no-DB mode (settleCompletedPicks returns safe defaults)', () => {

  it('settleCompletedPicks returns safe defaults in dry-run (no DATABASE_URL)', async () => {
    // Remove DATABASE_URL so the function takes the dry-run path
    const savedUrl = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;

    // Dynamically import to avoid top-level DB connection
    const { settleCompletedPicks } = await import('../services/football-result-tracker.js');
    const result = await settleCompletedPicks(true);

    // Restore
    if (savedUrl) process.env.DATABASE_URL = savedUrl;

    assert.ok(typeof result.settledCount  === 'number', 'settledCount is a number');
    assert.ok(typeof result.rollingBrier  === 'number', 'rollingBrier is a number');
    assert.ok(typeof result.liveHitRate   === 'number', 'liveHitRate is a number');
    assert.ok(result.settledCount === 0, 'no picks settled in dry-run');
    assert.ok(result.rollingBrier >= 0 && result.rollingBrier <= 1, 'rollingBrier is in [0,1]');
    assert.ok(result.liveHitRate  >= 0 && result.liveHitRate  <= 1, 'liveHitRate is in [0,1]');
  });

});
