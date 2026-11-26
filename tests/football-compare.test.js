import test from "node:test";
import assert from "node:assert/strict";
import { buildComparison, formatComparison, joinPairs } from "../services/football-compare.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function poisson(lam, r) {
  const L = Math.exp(-lam);
  let k = 0, p = 1;
  do { k++; p *= r(); } while (p > L);
  return k - 1;
}
const pU25 = (l) => Math.exp(-l) * (1 + l + (l * l) / 2);

// Real goals come from the TRUE total. modelNoise / marketNoise are how wrong each source's total is.
function makePairs({ n, seed, modelNoise, marketNoise, withOdds = true }) {
  const r = rng(seed);
  const pairs = [];
  for (let i = 0; i < n; i++) {
    const trueTotal = 1.8 + r() * 1.8;
    const share = 0.55;
    const hg = poisson(trueTotal * share, r), ag = poisson(trueTotal * (1 - share), r);
    const modelTotal = Math.max(0.5, trueTotal + (r() - 0.5) * 2 * modelNoise);
    const marketTotal = Math.max(0.5, trueTotal + (r() - 0.5) * 2 * marketNoise);
    pairs.push({
      rec: {
        fixture_id: String(i), model_lam_home: modelTotal * share, model_lam_away: modelTotal * (1 - share),
        market_under25: withOdds ? pU25(marketTotal) : null,
      },
      res: { home_goals: hg, away_goals: ag },
    });
  }
  return pairs;
}

test("when the market is the better predictor, the report says so and prefers a high market weight", () => {
  const c = buildComparison(makePairs({ n: 900, seed: 3, modelNoise: 0.9, marketNoise: 0.1 }), { bootstrap: 300 });
  assert.equal(c.enough, true);
  assert.equal(c.events.under25.marketClearlyBetter, true);
  assert.ok(c.events.under25.bestW >= 0.75);
  assert.match(c.verdict, /market total predicts Under 2\.5 better/);
});

test("when the model is the better predictor, the report says so and prefers a low market weight", () => {
  const c = buildComparison(makePairs({ n: 900, seed: 4, modelNoise: 0.1, marketNoise: 0.9 }), { bootstrap: 300 });
  assert.equal(c.events.under25.modelClearlyBetter, true);
  assert.ok(c.events.under25.bestW <= 0.25);
  assert.match(c.verdict, /model alone predicts Under 2\.5 better/);
});

test("with equally good sources there is no clear winner", () => {
  const c = buildComparison(makePairs({ n: 900, seed: 5, modelNoise: 0.3, marketNoise: 0.3 }), { bootstrap: 300 });
  assert.equal(c.events.under25.marketClearlyBetter, false);
  assert.equal(c.events.under25.modelClearlyBetter, false);
  assert.ok(!/model alone predicts|market total predicts/.test(c.verdict));
});

test("when both sources are noisy, blending beats the model alone and the report says so", () => {
  const c = buildComparison(makePairs({ n: 900, seed: 12, modelNoise: 0.7, marketNoise: 0.7 }), { bootstrap: 300 });
  assert.ok(c.events.under25.clearBlendWs.length > 0);
  assert.match(c.verdict, /Mixing the market into the model beats the model alone/);
});

test("too little data is labelled as such and never presented as a verdict", () => {
  const c = buildComparison(makePairs({ n: 40, seed: 6, modelNoise: 0.9, marketNoise: 0.1 }), { bootstrap: 100 });
  assert.equal(c.enough, false);
  assert.match(c.verdict, /Not enough data yet: 40 settled matches with odds, need at least 100/);
});

test("without any market odds only the model's own calibration is reported", () => {
  const c = buildComparison(makePairs({ n: 50, seed: 7, modelNoise: 0.2, marketNoise: 0.2, withOdds: false }));
  assert.equal(c.nWithOdds, 0);
  assert.equal(c.events, null);
  assert.equal(c.modelOnly.n, 50);
  assert.match(c.verdict, /No settled matches with market odds yet/);
});

test("report text has the verdict, calibration and weight tables", () => {
  const c = buildComparison(makePairs({ n: 150, seed: 8, modelNoise: 0.4, marketNoise: 0.4 }), { bootstrap: 100 });
  const txt = formatComparison(c, { logRows: 200, bad: 0, pending: 3 });
  for (const part of ["VERDICT", "Model alone on all", "Goal totals", "Under 2.5", "certain NO", "certain YES", "market weight", "pending results: 3"]) {
    assert.ok(txt.includes(part), part);
  }
});

test("joining uses the last pre-kickoff snapshot and ignores matches without a result", () => {
  const HOUR = 3600000, t0 = Date.UTC(2026, 10, 22, 9);
  const k = new Date(t0 + 10 * HOUR).toISOString();
  const log = [
    { fixture_id: "1", logged_at: new Date(t0).toISOString(), kickoff_at: k, market_under25: 0.5 },
    { fixture_id: "1", logged_at: new Date(t0 + 5 * HOUR).toISOString(), kickoff_at: k, market_under25: 0.55 },
    { fixture_id: "2", logged_at: new Date(t0).toISOString(), kickoff_at: k, market_under25: 0.5 },
  ];
  const pairs = joinPairs(log, [{ fixture_id: "1", home_goals: 1, away_goals: 0 }]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].rec.market_under25, 0.55);
});
