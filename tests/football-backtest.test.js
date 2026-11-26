import test from "node:test";
import assert from "node:assert/strict";
import { pNoRun3 } from "../services/football-history.js";
import { runBacktest, summarizeRows, shrinkCurve, formatReport, pCertainOutcomes } from "../services/football-backtest.js";
// ---- synthetic leagues (TEST DATA ONLY) ----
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
function makeLeague({ seed, nTeams, rounds, spread }) {
  const r = rng(seed);
  const teams = Array.from({ length: nTeams }, (_, i) => i + 1);
  const att = {}, lk = {};
  teams.forEach((t, i) => {
    const z = nTeams > 1 ? i / (nTeams - 1) - 0.5 : 0;
    att[t] = 1 + spread * z;
    lk[t] = 1 - spread * z;
  });
  const out = [];
  let id = 1;
  const start = Date.UTC(2025, 0, 1);
  for (let round = 0; round < rounds; round++) {
    for (const h of teams) for (const a of teams) {
      if (h === a) continue;
      out.push({
        fixture_id: id,
        kickoff_at: new Date(start + id * 0.35 * 86400000).toISOString(),
        home_team_id: h, away_team_id: a,
        home_goals: poisson(1.4 * att[h] * lk[a], r),
        away_goals: poisson(1.1 * att[a] * lk[h], r),
      });
      id++;
    }
  }
  return out;
}

test("model probabilities of the observable outcomes are consistent with the exact P(NO)", () => {
  for (const [h, a] of [[1.3, 1.3], [2.0, 0.8], [0.7, 0.6], [3.0, 0.5]]) {
    const c = pCertainOutcomes(h, a);
    assert.ok(Math.abs(c.pCertainNo + c.pCertainYes + c.pAmbiguous - 1) < 1e-9);
    const pNo = pNoRun3(h, a);
    assert.ok(pNo >= c.pCertainNo - 1e-9, `P(NO) >= P(certain NO) for ${h},${a}`);
    assert.ok(pNo <= 1 - c.pCertainYes + 1e-9, `P(NO) <= 1 - P(certain YES) for ${h},${a}`);
  }
  // certain NO is exactly "both teams <= 2 goals" for independent Poisson goals
  const cdf2 = (l) => Math.exp(-l) * (1 + l + (l * l) / 2);
  assert.ok(Math.abs(pCertainOutcomes(1.4, 1.1).pCertainNo - cdf2(1.4) * cdf2(1.1)) < 1e-9);
});

test("on a league where teams really differ, a higher model P(NO) means more certain NOs and fewer certain YESes", () => {
  const ms = makeLeague({ seed: 5, nTeams: 10, rounds: 6, spread: 1.0 });
  const r = runBacktest(ms, { warmup: 150, bootstrap: 300 });
  assert.ok(r.n > 300);
  assert.ok(r.terciles.top.observedCertainNo > r.terciles.bottom.observedCertainNo);
  assert.ok(r.terciles.top.observedCertainYes < r.terciles.bottom.observedCertainYes);
  assert.ok(r.noBounds.modelInsideBounds);
});

test("on a league where all teams are identical, the model has no real edge over the constant baseline", () => {
  const ms = makeLeague({ seed: 9, nTeams: 10, rounds: 6, spread: 0 });
  const r = runBacktest(ms, { warmup: 150, bootstrap: 300 });
  assert.equal(r.beatsBaseline.certainNo, false);
  assert.equal(r.beatsBaseline.certainYes, false);
});

test("backtest is leak-free: changing FUTURE results does not change an earlier prediction", () => {
  const ms = makeLeague({ seed: 3, nTeams: 8, rounds: 5, spread: 0.8 });
  const base = runBacktest(ms.slice(0, 200), { warmup: 150, bootstrap: 50 });
  const tampered = ms.slice(0, 200);
  // the last scored match's own result changes, but its prediction must not
  const last = tampered[tampered.length - 1];
  const changed = [...tampered.slice(0, -1), { ...last, home_goals: 9, away_goals: 0 }];
  const r2 = runBacktest(changed, { warmup: 150, bootstrap: 50 });
  assert.equal(base.n, r2.n);
  assert.equal(base.model.meanPNo, r2.model.meanPNo);
});

test("shrinkage curve: on identical teams w=0 wins; on a league with real differences a w>0 beats w=0", () => {
  const flat = runBacktest(makeLeague({ seed: 21, nTeams: 10, rounds: 6, spread: 0 }), { warmup: 150, bootstrap: 100 });
  assert.equal(flat.shrinkage.bestBeatsZero, false);
  const real = runBacktest(makeLeague({ seed: 5, nTeams: 10, rounds: 6, spread: 1.0 }), { warmup: 150, bootstrap: 100 });
  assert.ok(real.shrinkage.bestW > 0);
});

test("pooling leagues: summarizeRows on combined rows counts every scored match", () => {
  const a = runBacktest(makeLeague({ seed: 5, nTeams: 8, rounds: 5, spread: 0.8 }), { warmup: 100, bootstrap: 50 });
  const b = runBacktest(makeLeague({ seed: 6, nTeams: 8, rounds: 5, spread: 0.8 }), { warmup: 100, bootstrap: 50 });
  const pooled = summarizeRows([...a.rows, ...b.rows], { bootstrap: 50 });
  assert.equal(pooled.n, a.n + b.n);
});

test("report text contains the key sections", () => {
  const r = runBacktest(makeLeague({ seed: 5, nTeams: 8, rounds: 5, spread: 0.8 }), { warmup: 100, bootstrap: 50 });
  const txt = formatReport("T", r);
  for (const part of ["certain NO", "certain YES", "terciles", "Shrinkage", "inside the bounds"]) assert.ok(txt.includes(part), part);
});