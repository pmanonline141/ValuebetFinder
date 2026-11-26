import test from "node:test";
import assert from "node:assert/strict";
import { scoreFixtures, selectPicks, loadHistory, seasonsToLoad, assessContext } from "../services/football-picks.js";
import { impliedTotalGoals, anchorToMarket } from "../services/football-market.js";
import { pNoRun3 } from "../services/football-history.js";
import { buildPickMessage, buildReportMessage, formatKickoff, sendTelegram, escapeHtml } from "../services/football-alerts.js";

// ---- synthetic league (TEST DATA ONLY) ----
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
function makeLeague(seed = 11) {
  const r = rng(seed);
  const teams = [1, 2, 3, 4, 5, 6, 7, 8];
  const attack = { 1: 1.5, 2: 1.2, 3: 1.0, 4: 1.0, 5: 0.8, 6: 0.7, 7: 0.6, 8: 0.5 };
  const leaky = { 1: 0.6, 2: 0.8, 3: 1.0, 4: 1.0, 5: 1.1, 6: 1.2, 7: 1.4, 8: 1.5 };
  const out = [];
  let id = 1;
  const start = Date.UTC(2025, 7, 1);
  for (let round = 0; round < 8; round++) {
    for (const h of teams) for (const a of teams) {
      if (h === a) continue;
      out.push({
        fixture_id: id++,
        kickoff_at: new Date(start + id * 0.4 * 86400000).toISOString(),
        home_team_id: h, away_team_id: a,
        home_goals: poisson(1.4 * attack[h] * leaky[a], r),
        away_goals: poisson(1.1 * attack[a] * leaky[h], r),
      });
    }
  }
  return out;
}
const KICK = new Date(Date.UTC(2026, 3, 1)).toISOString();
const fx = (id, h, a, hn, an) => ({
  fixture_id: String(id), source: "football-data.org", league_code: "TST", league_name: "Test League",
  home_team_id: h, away_team_id: a, home_team: hn, away_team: an, kickoff_at: KICK, hours_to_kickoff: 40,
});

test("each match is scored from its own history: values differ, nothing is a placeholder", () => {
  const hist = { TST: makeLeague() };
  const { scored, skipped } = scoreFixtures([fx(1, 1, 8, "A", "H"), fx(2, 5, 6, "E", "F"), fx(3, 3, 4, "C", "D")], hist);
  assert.equal(skipped.length, 0);
  assert.equal(scored.length, 3);
  const probs = new Set(scored.map((p) => p.calibrated_prob_no.toFixed(6)));
  assert.equal(probs.size, 3, "probabilities differ per match");
  const forms = new Set(scored.map((p) => p.form_home + "|" + p.form_away));
  assert.ok(forms.size > 1, "form differs across matches");
  for (const p of scored) {
    assert.match(p.form_home, /^[✅➖❌]{5}$/u);
    assert.ok(!/3W-1D-2W/.test(p.h2h_text));
    assert.ok(p.drivers.length >= 1);
  }
});

test("scoring is deterministic: the same inputs give the same probability", () => {
  const hist = { TST: makeLeague() };
  const a = scoreFixtures([fx(1, 1, 8, "A", "H")], hist).scored[0].calibrated_prob_no;
  const b = scoreFixtures([fx(1, 1, 8, "A", "H")], hist).scored[0].calibrated_prob_no;
  assert.equal(a, b);
});

test("matches without enough history are skipped with a reason, never scored", () => {
  const hist = { TST: makeLeague(), EMPTY: [] };
  const unknown = fx(9, 1, 999, "A", "Nobody FC");
  const noHist = { ...fx(10, 1, 2, "A", "B"), league_code: "EMPTY" };
  const missing = { ...fx(11, 1, 2, "A", "B"), league_code: "NOPE" };
  const { scored, skipped } = scoreFixtures([unknown, noHist, missing], hist);
  assert.equal(scored.length, 0);
  assert.equal(skipped.length, 3);
  assert.match(skipped[0].reason, /Nobody FC/);
});

test("selection never sends LOW picks, never pads, and respects maxPicks", () => {
  const mk = (id, tier, p, flags = []) => ({ fixture_id: id, confidence: tier, calibrated_prob_no: p, composite_score: Math.round(p * 100), flags });
  const scored = [mk(1, "LOW", 0.9), mk(2, "MEDIUM", 0.8), mk(3, "HIGH", 0.85), mk(4, "ELITE", 0.88, ["bad market"]), mk(5, "MEDIUM", 0.79)];
  const picks = selectPicks(scored, { maxPicks: 2, minPNo: 0.7, minTier: "MEDIUM" });
  assert.deepEqual(picks.map((p) => p.fixture_id), [3, 2]);
  assert.deepEqual(selectPicks([mk(1, "LOW", 0.95)], { maxPicks: 10 }), []);
  assert.deepEqual(selectPicks(scored, { maxPicks: 10, minPNo: 0.99 }), []);
});

test("a model probability below the market's Under 2.5 probability is flagged", () => {
  const ctx = { pNo: 0.6, dataGames: 30, league: { avgHome: 1.4, avgAway: 1.1 } };
  const a = assessContext(ctx, { under25Prob: 0.7 });
  assert.ok(a.flags.length > 0);
  assert.equal(assessContext(ctx, { under25Prob: 0.5 }).flags.length, 0);
});

test("thin data caps the tier at LOW", () => {
  const ctx = { pNo: 0.95, dataGames: 9, league: { avgHome: 1.4, avgAway: 1.1 } };
  assert.equal(assessContext(ctx).tier, "LOW");
});

test("a failed season is logged and left out, not replaced with fake data", async () => {
  const warnings = [];
  const fetchSeason = async (code, s) => {
    if (s === 2025) throw new Error("plan restriction");
    return [{ fixture_id: 1 }];
  };
  const out = await loadHistory(["X"], [2026, 2025], fetchSeason, { warn: (m) => warnings.push(m) });
  assert.equal(out.X.length, 1);
  assert.match(warnings[0], /2025 unavailable: plan restriction/);
  assert.deepEqual(seasonsToLoad(new Date(Date.UTC(2026, 10, 12))), [2026, 2025]);
  assert.deepEqual(seasonsToLoad(new Date(Date.UTC(2027, 2, 12))), [2027, 2026, 2025]);
});

test("kickoff time and zone label always agree (Lagos is UTC+1, WAT)", () => {
  const s = formatKickoff("2026-11-14T21:30:00.000Z", "Africa/Lagos");
  assert.match(s, /22:30/);
  assert.match(s, /WAT|GMT\+1/);
  assert.match(formatKickoff("2026-11-14T23:30:00.000Z", "Africa/Lagos"), /00:30/);
});

test("pick message is built from the pick's own fields and escapes HTML", () => {
  const hist = { TST: makeLeague() };
  const pick = scoreFixtures([fx(1, 1, 8, "Arsenal <&> FC", "Hull")], hist).scored[0];
  const msg = buildPickMessage(pick);
  assert.ok(msg.includes(pick.form_home) && msg.includes(pick.form_away));
  assert.ok(msg.includes(pick.h2h_text));
  assert.ok(msg.includes("Arsenal &lt;&amp;&gt; FC"));
  assert.ok(!msg.includes("3W-1D-2W"));
  assert.ok(msg.includes("not a guarantee"));
  assert.equal(escapeHtml("<b>"), "&lt;b&gt;");
});

test("daily report never shows a performance number without graded picks", () => {
  const base = { runtime: "1.0", windowHoursUsed: 72, fixturesFound: 2, scored: 1, skipped: 1, skipReasons: [], picksSelected: 0, alertsSent: 0, topPick: null, dryRun: true };
  const msg = buildReportMessage({ ...base, live: null });
  assert.match(msg, /no graded picks yet/);
  assert.ok(!msg.includes("81.5") && !msg.includes("0.198"));
  assert.match(msg, /window used: 72h/);
  assert.match(msg, /Sent to Telegram: 0 \(dry run\)/);
  const live = buildReportMessage({ ...base, live: { graded: 4, total: 6, hit: 0.75, brier: 0.19 } });
  assert.match(live, /graded 4 of 6 picks/);
});

test("dry run never touches the network", async () => {
  const res = await sendTelegram("hello <b>x</b>", true);
  assert.deepEqual(res, { sent: false });
});

const pU25 = (l) => Math.exp(-l) * (1 + l + (l * l) / 2);

test("market-implied total goals inverts P(Under 2.5)", () => {
  for (const L of [1.8, 2.4, 3.1]) assert.ok(Math.abs(impliedTotalGoals(pU25(L)) - L) < 1e-6);
  assert.equal(impliedTotalGoals(0.001), null);
  assert.equal(impliedTotalGoals(null), null);
});

test("anchoring moves the goal total toward the market and keeps the home/away split", () => {
  const a = anchorToMarket(1.0, 1.2, pU25(3.0), 0.75); // model total 2.2, market total 3.0
  assert.ok(Math.abs(a.total - (0.75 * 3.0 + 0.25 * 2.2)) < 1e-6);
  assert.ok(Math.abs(a.lamH / a.lamA - 1.0 / 1.2) < 1e-9);
  assert.ok(a.pNo < pNoRun3(1.0, 1.2), "more goals expected means a lower P(NO)");
  const same = anchorToMarket(1.0, 1.2, pU25(2.2), 0.75); // market agrees with the model
  assert.ok(Math.abs(same.pNo - pNoRun3(1.0, 1.2)) < 1e-6);
});

test("scoreFixtures anchors to the market; drivers and goals used stay consistent", () => {
  const hist = { TST: makeLeague() };
  const f = fx(1, 1, 8, "A", "H");
  const plain = scoreFixtures([f], hist).scored[0];
  const market = { [f.fixture_id]: { under25Prob: pU25(plain.model_total + 0.6) } };
  const anchored = scoreFixtures([f], hist, market).scored[0];
  assert.equal(plain.anchored, false);
  assert.equal(anchored.anchored, true);
  assert.ok(anchored.calibrated_prob_no < plain.calibrated_prob_no);
  assert.ok(Math.abs(anchored.xg.home + anchored.xg.away - (0.75 * (plain.model_total + 0.6) + 0.25 * plain.model_total)) < 1e-4);
  assert.equal(anchored.pno_model_only, plain.calibrated_prob_no);
});

test("requireMarket drops picks without odds; minHoursToKickoff drops matches too close to kickoff", () => {
  const NOW = Date.UTC(2026, 10, 21, 13, 0);
  const mk = (id, anchored, hrs) => ({
    fixture_id: id, confidence: "HIGH", calibrated_prob_no: 0.85, composite_score: 80, flags: [],
    anchored, kickoff_at: new Date(NOW + hrs * 3600000).toISOString(),
  });
  const list = [mk(1, true, 0.5), mk(2, true, 3), mk(3, false, 5)];
  assert.deepEqual(selectPicks(list, { requireMarket: true, minHoursToKickoff: 1, now: NOW }).map((p) => p.fixture_id), [2]);
  assert.deepEqual(selectPicks(list, { now: NOW }).map((p) => p.fixture_id).sort(), [1, 2, 3]);
});

test("alert shows the market anchoring when present and says so when absent", () => {
  const hist = { TST: makeLeague() };
  const f = fx(1, 1, 8, "A", "H");
  const plain = scoreFixtures([f], hist).scored[0];
  const anchored = scoreFixtures([f], hist, { [f.fixture_id]: { under25Prob: pU25(plain.model_total + 0.5) } }).scored[0];
  const m1 = buildPickMessage(anchored);
  assert.ok(m1.includes("implies") && m1.includes("Model alone said"));
  assert.ok(buildPickMessage(plain).includes("model only"));
});