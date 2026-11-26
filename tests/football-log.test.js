import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import {
  readJsonl, appendJsonl, buildLogRecord, appendPredictions, latestPreKickoff, pendingFixtures, settleFromHistory,
} from "../services/football-log.js";
import { collectOnce, readUnder25 } from "../services/football-collector.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "fb-"));
const HOUR = 3600000;

const rec = (id, loggedAt, kickoff, mkt = null) => ({
  fixture_id: id, logged_at: loggedAt, kickoff_at: kickoff, league_code: "TST", market_under25: mkt,
});

test("reading a log reports unreadable lines instead of hiding them", () => {
  const f = path.join(tmp(), "x.jsonl");
  fs.writeFileSync(f, '{"a":1}\nnot json\n\n{"a":2}\n');
  const { rows, bad } = readJsonl(f);
  assert.equal(rows.length, 2);
  assert.equal(bad, 1);
  assert.deepEqual(readJsonl(path.join(tmp(), "missing.jsonl")), { rows: [], bad: 0 });
});

test("repeat snapshots are skipped, a changed market price or a later snapshot is kept", () => {
  const file = path.join(tmp(), "log.jsonl");
  const t0 = Date.UTC(2026, 10, 22, 9, 0);
  const k = new Date(t0 + 20 * HOUR).toISOString();
  const at = (h) => new Date(t0 + h * HOUR).toISOString();
  assert.deepEqual(appendPredictions([rec("1", at(0), k, 0.5)], { file }), { appended: 1, skipped: 0 });
  assert.deepEqual(appendPredictions([rec("1", at(1), k, 0.5)], { file }), { appended: 0, skipped: 1 }); // same price, <2h
  assert.deepEqual(appendPredictions([rec("1", at(1.5), k, 0.55)], { file }), { appended: 1, skipped: 0 }); // price moved
  assert.deepEqual(appendPredictions([rec("1", at(6), k, 0.55)], { file }), { appended: 1, skipped: 0 }); // 4.5h later
  assert.equal(readJsonl(file).rows.length, 3);
});

test("analysis uses the last snapshot taken at least 1 hour before kickoff", () => {
  const t0 = Date.UTC(2026, 10, 22, 9, 0);
  const k = new Date(t0 + 10 * HOUR).toISOString();
  const at = (h) => new Date(t0 + h * HOUR).toISOString();
  const rows = [rec("1", at(0), k, 0.5), rec("1", at(6), k, 0.52), rec("1", at(9.5), k, 0.6), rec("2", at(9.6), k, 0.5)];
  const best = latestPreKickoff(rows, 1);
  assert.equal(best.get("1").market_under25, 0.52); // 9.5h snapshot is only 0.5h before kickoff
  assert.equal(best.has("2"), false);
});

test("pending and settlement: waits 3h after kickoff, labels exactly, never settles twice", () => {
  const t0 = Date.UTC(2026, 10, 22, 12, 0);
  const k = new Date(t0).toISOString();
  const logRows = [rec("10", new Date(t0 - 5 * HOUR).toISOString(), k), rec("11", new Date(t0 - 5 * HOUR).toISOString(), k), rec("12", new Date(t0 - 5 * HOUR).toISOString(), k)];
  assert.equal(pendingFixtures(logRows, [], t0 + 2 * HOUR).length, 0);
  const pending = pendingFixtures(logRows, [], t0 + 4 * HOUR);
  assert.equal(pending.length, 3);
  const history = { TST: [
    { fixture_id: 10, home_goals: 1, away_goals: 1 },
    { fixture_id: 11, home_goals: 3, away_goals: 0 },
    // 12 not finished/known yet
  ] };
  const { results, stillPending } = settleFromHistory(pending, history, t0 + 4 * HOUR);
  assert.deepEqual(results.map((r) => [r.fixture_id, r.label]), [["10", "NO"], ["11", "YES"]]);
  assert.deepEqual(stillPending.map((p) => p.fixture_id), ["12"]);
  assert.equal(pendingFixtures(logRows, results, t0 + 4 * HOUR).length, 1);
  const withOrder = settleFromHistory([{ fixture_id: "13", league_code: "TST", kickoff_at: k }], { TST: [{ fixture_id: 13, home_goals: 3, away_goals: 1 }] });
  assert.equal(withOrder.results[0].label, null); // goal order decides: not gradable from the score
});

test("log records recover the model's own goal rates and carry the market price", () => {
  const pick = {
    fixture_id: 7, source: "football-data.org", league_code: "TST", league_name: "T", home_team: "A", away_team: "B",
    kickoff_at: "2026-11-22T20:00:00.000Z", model_total: 2.4, xg: { home: 1.8, away: 1.2 }, // anchored pair, same split
    market: { has_odds: true, under25_floor: 0.5 }, market_total: 2.6, pno_model_only: 0.8, calibrated_prob_no: 0.78,
    anchored: true, base_pno: 0.8, confidence: "LOW", data_games: 40, model_version: "v",
  };
  const r = buildLogRecord(pick, "2026-11-22T09:00:00.000Z");
  assert.ok(Math.abs(r.model_lam_home - 1.44) < 1e-9 && Math.abs(r.model_lam_away - 0.96) < 1e-9);
  assert.equal(r.market_under25, 0.5);
  assert.equal(r.fixture_id, "7");
  assert.equal(buildLogRecord({ ...pick, market: { has_odds: false, under25_floor: null }, anchored: false }).market_under25, null);
});

test("odds entries are read only when they hold a usable probability", () => {
  assert.deepEqual(readUnder25({ has_odds: true, under25_fair_prob: 0.55 }), { under25Prob: 0.55 });
  assert.equal(readUnder25({ has_odds: false, under25_fair_prob: null, reason: "none" }), null);
  assert.equal(readUnder25({ has_odds: true, under25_fair_prob: 1.4 }), null);
  assert.equal(readUnder25(null), null);
});

// ---- full daily cycle with fake data sources (TEST DATA ONLY) ----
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
  const out = [];
  let id = 1;
  const start = Date.UTC(2025, 7, 1);
  for (let round = 0; round < 8; round++) {
    for (const h of teams) for (const a of teams) {
      if (h === a) continue;
      out.push({
        fixture_id: id++, kickoff_at: new Date(start + id * 0.4 * 86400000).toISOString(),
        home_team_id: h, away_team_id: a,
        home_goals: poisson(1.3 + 0.1 * h - 0.1 * a, r), away_goals: poisson(1.0 + 0.1 * a - 0.1 * h, r),
      });
    }
  }
  return out;
}

test("daily cycle: logs predictions, dedupes a rerun, then settles results once", async () => {
  const dir = tmp();
  const logPath = path.join(dir, "log.jsonl"), resultsPath = path.join(dir, "results.jsonl");
  const quiet = { log: () => {}, warn: () => {} };
  const config = { leagues: [{ id: 1, code: "TST", name: "Test League", enabled: true, odds_key: "x" }], selection: {} };
  const NOW = new Date(Date.UTC(2026, 2, 1, 9, 0));
  const kick = new Date(NOW.getTime() + 10 * HOUR).toISOString();
  const fx = (id, h, a, hn, an) => ({
    fixture_id: String(id), league_id: 1, league_code: "TST", league_name: "Test League",
    home_team: hn, away_team: an, home_team_id: h, away_team_id: a, kickoff_at: kick, hours_to_kickoff: 10, source: "football-data.org",
  });
  const fixtures = [fx(9001, 1, 8, "A", "H"), fx(9002, 5, 6, "E", "F"), fx(9003, 3, 4, "C", "D")];
  const history = makeLeague();
  let upcoming = fixtures;
  let finished = [];
  const deps = {
    fetchUpcoming: async () => upcoming,
    fetchLeagueOdds: async () => ({}),
    extractMatchOdds: (_o, home) => (home === "A" ? { has_odds: true, under25_fair_prob: 0.5 } : { has_odds: false, reason: "none" }),
    fetchSeason: async (_c, s) => (s === 2025 ? history : s === 2026 ? finished : []),
  };

  const s1 = await collectOnce({ config, deps, now: NOW, logPath, resultsPath, log: quiet });
  assert.equal(s1.fixtures, 3);
  assert.equal(s1.scored, 3);
  assert.equal(s1.withOdds, 1);
  assert.equal(s1.logged.appended, 3);
  const rows = readJsonl(logPath).rows;
  assert.equal(rows.length, 3);
  assert.equal(rows.find((r) => r.fixture_id === "9001").market_under25, 0.5);
  assert.equal(rows.find((r) => r.fixture_id === "9002").market_under25, null);
  assert.ok(rows.every((r) => r.model_lam_home > 0 && r.model_lam_away > 0));

  const s2 = await collectOnce({ config, deps, now: NOW, logPath, resultsPath, log: quiet });
  assert.equal(s2.logged.appended, 0);
  assert.equal(readJsonl(logPath).rows.length, 3);

  // later: the matches have finished
  upcoming = [];
  finished = [
    { fixture_id: 9001, kickoff_at: kick, home_team_id: 1, away_team_id: 8, home_goals: 1, away_goals: 1 },
    { fixture_id: 9002, kickoff_at: kick, home_team_id: 5, away_team_id: 6, home_goals: 3, away_goals: 0 },
    { fixture_id: 9003, kickoff_at: kick, home_team_id: 3, away_team_id: 4, home_goals: 3, away_goals: 1 },
  ];
  const later = new Date(NOW.getTime() + 14 * HOUR);
  const s3 = await collectOnce({ config, deps, now: later, logPath, resultsPath, log: quiet });
  assert.equal(s3.settled, 3);
  const results = readJsonl(resultsPath).rows;
  assert.deepEqual(results.map((r) => [r.fixture_id, r.label]).sort(), [["9001", "NO"], ["9002", "YES"], ["9003", null]]);

  const s4 = await collectOnce({ config, deps, now: later, logPath, resultsPath, log: quiet });
  assert.equal(s4.settled, 0);
  assert.equal(readJsonl(resultsPath).rows.length, 3);
});
