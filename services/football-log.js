// services/football-log.js
// Append-only prediction log + settlement, stored as JSON lines under data/ (NOT in the cache folder,
// so clearing the cache never deletes it).
//
//   data/football-log.jsonl      one line per prediction snapshot (what we knew before kickoff)
//   data/football-results.jsonl  one line per finished match (final score, exact label if known)
//
// The log is never edited or rewritten. Analysis picks the LAST snapshot taken at least
// `minHours` before kickoff, i.e. what someone could actually have acted on.

import fs from "fs";
import path from "path";
import { certainLabel } from "./football-history.js";

export const LOG_PATH = process.env.FOOTBALL_LOG_PATH || path.resolve("data", "football-log.jsonl");
export const RESULTS_PATH = process.env.FOOTBALL_RESULTS_PATH || path.resolve("data", "football-results.jsonl");
const HOUR = 3600000;

/** Reads a JSON-lines file. Unreadable lines are counted, never silently dropped. */
export function readJsonl(file) {
  if (!fs.existsSync(file)) return { rows: [], bad: 0 };
  const rows = [];
  let bad = 0;
  for (const line of fs.readFileSync(file, "utf-8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      bad++;
    }
  }
  return { rows, bad };
}

export function appendJsonl(file, rows) {
  if (!rows.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");
}

/** Turns a scored pick into a log record. The model's own goal rates are recovered exactly. */
export function buildLogRecord(pick, loggedAt = new Date().toISOString()) {
  // pick.xg is the final (possibly market-anchored) pair; anchoring keeps the home/away split,
  // so the model's own pair is its share of the model total.
  const share = pick.xg.home / (pick.xg.home + pick.xg.away);
  return {
    v: 1,
    logged_at: loggedAt,
    fixture_id: String(pick.fixture_id),
    source: pick.source,
    league_code: pick.league_code,
    league_name: pick.league_name,
    home_team: pick.home_team,
    away_team: pick.away_team,
    kickoff_at: pick.kickoff_at,
    model_lam_home: pick.model_total * share,
    model_lam_away: pick.model_total * (1 - share),
    market_under25: pick.market?.has_odds ? pick.market.under25_floor : null,
    market_total: pick.market_total ?? null,
    p_no_model_only: pick.pno_model_only,
    p_no_final: pick.calibrated_prob_no,
    anchored: !!pick.anchored,
    base_pno: pick.base_pno,
    tier: pick.confidence,
    data_games: pick.data_games,
    model_version: pick.model_version,
  };
}

const sameMarket = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 1e-4);

/**
 * Appends records, skipping a snapshot that would repeat the previous one for the same fixture
 * (logged less than 2 hours earlier with the same market price). A changed price is kept.
 */
export function appendPredictions(records, { file = LOG_PATH } = {}) {
  const { rows } = readJsonl(file);
  const last = new Map();
  for (const r of rows) {
    const p = last.get(r.fixture_id);
    if (!p || r.logged_at > p.logged_at) last.set(r.fixture_id, r);
  }
  const out = [];
  for (const rec of records) {
    const p = last.get(rec.fixture_id);
    const recent = p && Date.parse(rec.logged_at) - Date.parse(p.logged_at) < 2 * HOUR;
    if (recent && sameMarket(p.market_under25, rec.market_under25)) continue;
    out.push(rec);
    last.set(rec.fixture_id, rec);
  }
  appendJsonl(file, out);
  return { appended: out.length, skipped: records.length - out.length };
}

/** For each fixture: the latest snapshot logged at least `minHours` before kickoff. */
export function latestPreKickoff(rows, minHours = 1) {
  const best = new Map();
  for (const r of rows) {
    const lead = (Date.parse(r.kickoff_at) - Date.parse(r.logged_at)) / HOUR;
    if (!(lead >= minHours)) continue;
    const p = best.get(r.fixture_id);
    if (!p || r.logged_at > p.logged_at) best.set(r.fixture_id, r);
  }
  return best;
}

/** Fixtures that kicked off more than `afterHours` ago and have no stored result yet. */
export function pendingFixtures(logRows, resultRows, now = Date.now(), afterHours = 3) {
  const done = new Set(resultRows.map((r) => r.fixture_id));
  const seen = new Map();
  for (const r of logRows) {
    if (done.has(r.fixture_id) || seen.has(r.fixture_id)) continue;
    if (Date.parse(r.kickoff_at) + afterHours * HOUR < now) {
      seen.set(r.fixture_id, { fixture_id: r.fixture_id, league_code: r.league_code, kickoff_at: r.kickoff_at });
    }
  }
  return [...seen.values()];
}

/**
 * Matches pending fixtures to finished matches by fixture id. The final score comes from the
 * same provider that supplied the fixture, so the ids agree. Fixtures not found stay pending.
 */
export function settleFromHistory(pending, historyByCode, now = Date.now()) {
  const byLeague = new Map();
  const index = (code) => {
    if (!byLeague.has(code)) byLeague.set(code, new Map((historyByCode[code] || []).map((m) => [String(m.fixture_id), m])));
    return byLeague.get(code);
  };
  const results = [];
  const stillPending = [];
  for (const p of pending) {
    const m = index(p.league_code).get(p.fixture_id);
    if (!m || !Number.isInteger(m.home_goals) || !Number.isInteger(m.away_goals)) {
      stillPending.push(p);
      continue;
    }
    results.push({
      fixture_id: p.fixture_id,
      league_code: p.league_code,
      kickoff_at: p.kickoff_at,
      home_goals: m.home_goals,
      away_goals: m.away_goals,
      label: certainLabel(m.home_goals, m.away_goals), // "NO", "YES", or null when goal order decides
      settled_at: new Date(now).toISOString(),
    });
  }
  return { results, stillPending };
}

export default { readJsonl, appendJsonl, buildLogRecord, appendPredictions, latestPreKickoff, pendingFixtures, settleFromHistory, LOG_PATH, RESULTS_PATH };
