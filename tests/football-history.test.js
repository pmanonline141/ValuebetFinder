import test from "node:test";
import assert from "node:assert/strict";
import {
  priorTo, teamMatches, formBars, teamProfile, leagueRates,
  fitStrengths, expectedGoals, pNoRun3, headToHead, buildMatchContext,
} from "../services/football-history.js";

// ---- seeded RNG + synthetic league (TEST DATA ONLY, never used by the bot) ----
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
function makeLeague(seed = 7) {
  const r = rng(seed);
  const teams = [1, 2, 3, 4, 5, 6, 7, 8];
  const attack = { 1: 1.5, 2: 1.2, 3: 1.0, 4: 1.0, 5: 0.9, 6: 0.8, 7: 0.7, 8: 0.6 };
  const leaky = { 1: 0.7, 2: 0.9, 3: 1.0, 4: 1.0, 5: 1.1, 6: 1.1, 7: 1.3, 8: 1.4 };
  const out = [];
  let id = 1;
  const start = Date.UTC(2025, 7, 1);
  for (let round = 0; round < 8; round++) {
    for (const h of teams) for (const a of teams) {
      if (h === a) continue;
      out.push({
        fixture_id: id++,
        kickoff_at: new Date(start + (id * 1.2) * 86400000 / 3).toISOString(),
        home_team_id: h,
        away_team_id: a,
        home_goals: poisson(1.4 * attack[h] * leaky[a], r),
        away_goals: poisson(1.1 * attack[a] * leaky[h], r),
      });
    }
  }
  return out;
}

test("pNoRun3 equals simulation of two independent Poisson processes", () => {
  const r = rng(123);
  for (const [lh, la] of [[1.4, 1.1], [2.4, 0.6], [0.8, 0.7]]) {
    let no = 0;
    const N = 200000;
    for (let i = 0; i < N; i++) {
      const ev = [];
      for (let k = poisson(lh, r); k > 0; k--) ev.push([r(), "H"]);
      for (let k = poisson(la, r); k > 0; k--) ev.push([r(), "A"]);
      ev.sort((x, y) => x[0] - y[0]);
      let run = 0, last = null, hit = false;
      for (const [, s] of ev) {
        run = s === last ? run + 1 : 1;
        last = s;
        if (run >= 3) { hit = true; break; }
      }
      if (!hit) no++;
    }
    assert.ok(Math.abs(no / N - pNoRun3(lh, la)) < 0.005, `lam ${lh}/${la}`);
  }
});

test("pNoRun3 sanity: tiny scoring is ~1, heavy lopsided scoring is lower, deterministic", () => {
  assert.ok(pNoRun3(0.05, 0.05) > 0.999);
  assert.ok(pNoRun3(3.0, 0.4) < pNoRun3(1.5, 1.5));
  assert.equal(pNoRun3(1.4, 1.1), pNoRun3(1.4, 1.1));
});

test("priorTo never returns matches at or after the cutoff (no leakage)", () => {
  const ms = makeLeague();
  const cut = ms[100].kickoff_at;
  const p = priorTo(ms, cut);
  assert.ok(p.length > 0);
  assert.ok(p.every((m) => new Date(m.kickoff_at) < new Date(cut)));
  assert.ok(!p.some((m) => m.fixture_id === ms[100].fixture_id));
});

test("ratings use only prior matches: later results do not change earlier predictions", () => {
  const ms = makeLeague();
  const cut = ms[300].kickoff_at;
  const a = fitStrengths(ms, cut);
  const tampered = ms.map((m, i) => (i > 300 ? { ...m, home_goals: 9, away_goals: 9 } : m));
  const b = fitStrengths(tampered, cut);
  assert.deepEqual([...a.att.entries()], [...b.att.entries()]);
});

test("different teams produce different ratings, form and probabilities", () => {
  const ms = makeLeague();
  const asOf = new Date(Date.UTC(2027, 0, 1)).toISOString();
  const fit = fitStrengths(ms, asOf);
  assert.ok(fit.att.get(1) > fit.att.get(8), "strong attack rated above weak attack");
  assert.ok(fit.def.get(1) < fit.def.get(8), "tight defence rated below leaky defence");

  const f1 = { fixture_id: 9001, kickoff_at: asOf, home_team_id: 1, away_team_id: 8, home_team: "A", away_team: "H" };
  const f2 = { fixture_id: 9002, kickoff_at: asOf, home_team_id: 5, away_team_id: 6, home_team: "E", away_team: "F" };
  const c1 = buildMatchContext(ms, f1), c2 = buildMatchContext(ms, f2);
  assert.equal(c1.skip, false);
  assert.equal(c2.skip, false);
  assert.notEqual(c1.pNo, c2.pNo);
  assert.notEqual(c1.lamH, c2.lamH);
  assert.ok(c1.drivers.length >= 1 && c1.h2hText.startsWith("H2H"));
});

test("form is null without enough matches; never a placeholder", () => {
  assert.equal(formBars([{ gf: 1, ga: 0 }], 5), null);
  const tm = teamMatches(makeLeague(), 1);
  assert.match(formBars(tm, 5), /^[✅➖❌]{5}$/u);
});

test("H2H returns null when the teams never met in the data", () => {
  const ms = makeLeague().filter((m) => !(m.home_team_id + m.away_team_id === 3));
  assert.equal(headToHead(ms, 1, 2, new Date(Date.UTC(2027, 0, 1)).toISOString()), null);
});

test("matches are skipped with a reason when history is too thin", () => {
  const ms = makeLeague();
  const asOf = new Date(Date.UTC(2027, 0, 1)).toISOString();
  const unknown = { fixture_id: 1, kickoff_at: asOf, home_team_id: 1, away_team_id: 999, home_team: "A", away_team: "Nobody FC" };
  const c = buildMatchContext(ms, unknown);
  assert.equal(c.skip, true);
  assert.match(c.reason, /Nobody FC/);
  const few = buildMatchContext(ms.slice(0, 10), unknown);
  assert.equal(few.skip, true);
});

test("leagueRates gives honest bounds from final scores", () => {
  const r = leagueRates([
    { home_goals: 0, away_goals: 0 }, { home_goals: 1, away_goals: 1 },
    { home_goals: 3, away_goals: 0 }, { home_goals: 3, away_goals: 1 },
  ]);
  assert.equal(r.noLowerBound, 0.5);
  assert.equal(r.yesLowerBound, 0.25);
  assert.equal(r.noUpperBound, 0.75);
  assert.ok(teamProfile([], { minGames: 8 }) === null);
});
test("shrink pulls expected goals toward the league average: w=0 gives the baseline, w=1 the raw model", () => {
  const ms = makeLeague();
  const asOf = new Date(Date.UTC(2027, 0, 1)).toISOString();
  const f = { fixture_id: 1, kickoff_at: asOf, home_team_id: 1, away_team_id: 8, home_team: "A", away_team: "H" };
  const raw = buildMatchContext(ms, f, { shrink: 1 });
  const half = buildMatchContext(ms, f, { shrink: 0.5 });
  const zero = buildMatchContext(ms, f, { shrink: 0 });
  assert.equal(raw.lamH, buildMatchContext(ms, f).lamH);
  assert.ok(Math.abs(zero.pNo - pNoRun3(zero.league.avgHome, zero.league.avgAway)) < 1e-12);
  assert.ok(Math.abs(half.lamH - (zero.lamH + raw.lamH) / 2) < 1e-12);
  assert.ok(Math.abs(half.pNo - raw.pNo) < Math.abs(zero.pNo - raw.pNo));
});
