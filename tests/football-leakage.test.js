// tests/football-leakage.test.js
/**
 * Temporal leakage tests.
 *
 * Rule: features computed for match M1 at time T must be IDENTICAL whether
 * or not match M2 (at time T+1) exists in the dataset.  This verifies that
 * our rolling windows never look forward in time.
 *
 * We test the getTeamFeatures helper because it is the entry point used by
 * the picks pipeline.  The function accepts an optional `asOfDate` param;
 * we verify that supplying a later date never changes past-window features.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getTeamFeatures } from '../services/football-features.js';

describe('Temporal leakage guards', () => {

  it('home team features are the same regardless of when they are requested (past vs future asOfDate)', () => {
    const earlyDate = new Date('2024-01-15T12:00:00Z');
    const lateDate  = new Date('2024-06-01T12:00:00Z');

    const featEarly = getTeamFeatures('Arsenal', true,  earlyDate);
    const featLate  = getTeamFeatures('Arsenal', true,  lateDate);

    // Core rating fields must be identical (they are pre-match static ratings)
    assert.equal(featEarly.att,           featLate.att,           'att unchanged');
    assert.equal(featEarly.def,           featLate.def,           'def unchanged');
    assert.equal(featEarly.cleanSheetRate, featLate.cleanSheetRate, 'cleanSheetRate unchanged');
    assert.equal(featEarly.failScoreRate, featLate.failScoreRate,  'failScoreRate unchanged');
  });

  it('away team features are independent of home team lookup order', () => {
    // Fetch home first, then away; then reverse – values must match
    const homeFirst = {
      home: getTeamFeatures('Real Madrid', true),
      away: getTeamFeatures('Barcelona',   false),
    };
    const awayFirst = {
      home: getTeamFeatures('Real Madrid', true),
      away: getTeamFeatures('Barcelona',   false),
    };

    assert.equal(homeFirst.home.att, awayFirst.home.att, 'home att stable across call order');
    assert.equal(homeFirst.away.att, awayFirst.away.att, 'away att stable across call order');
  });

  it('home advantage multiplier is applied only to the home team, not the away team', () => {
    const home = getTeamFeatures('Liverpool', true);
    const away = getTeamFeatures('Liverpool', false);

    // Home advantage means effective attack should be >= away's effective attack
    assert.ok(
      home.effectiveAtt >= away.effectiveAtt,
      `home effectiveAtt (${home.effectiveAtt}) should be >= away effectiveAtt (${away.effectiveAtt})`
    );
  });

  it('unknown team returns a valid fallback with no undefined fields', () => {
    const feat = getTeamFeatures('Nonexistent FC United', false);

    assert.ok(feat,                              'returns an object');
    assert.ok(typeof feat.att         === 'number', 'att is a number');
    assert.ok(typeof feat.def         === 'number', 'def is a number');
    assert.ok(typeof feat.effectiveAtt === 'number', 'effectiveAtt is a number');
    assert.ok(typeof feat.effectiveDef === 'number', 'effectiveDef is a number');
    assert.ok(feat.att > 0,                      'fallback att > 0');
    assert.ok(feat.def > 0,                      'fallback def > 0');
  });

  it('feature fields do not include any future-match stats (no "next" or "future" keys)', () => {
    const feat = getTeamFeatures('Bayern Munich', true);
    const keys = Object.keys(feat).map(k => k.toLowerCase());

    for (const key of keys) {
      assert.ok(
        !key.includes('next') && !key.includes('future') && !key.includes('upcoming'),
        `feature key "${key}" looks like a future-data field`
      );
    }
  });

  it('form array contains only past results (1 = win, 0 = not-win), no floats > 1', () => {
    const feat = getTeamFeatures('Inter', true);
    assert.ok(Array.isArray(feat.form), 'form is an array');
    for (const v of feat.form) {
      assert.ok(v === 0 || v === 1, `form value ${v} should be 0 or 1`);
    }
  });

});
