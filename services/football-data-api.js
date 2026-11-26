 // services/football-data-api.js
/**
 * Provider policy (read this before changing anything):
 *  - football-data.org (FD): upcoming fixtures, finished history, season history,
 *    and grading by final score. Free tier has no goal order.
 *  - API-Football (AS): used ONLY to grade picks whose source is "api-sports"
 *    (goal events). It does NOT supply upcoming fixtures any more.
 *
 * Why: team IDs differ between providers. Fixtures from AS could never be matched
 * to history from FD, so those matches would be scored with no real history.
 * One provider must supply both the fixture and its history.
 *
 * No mock or fallback data. A failed request throws or returns null with a logged
 * reason. It never turns into an empty list that looks like "no matches".
 */

import axios from "axios";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { certainLabel } from "./football-history.js";

dotenv.config();

const API_SPORTS_KEY = process.env.API_FOOTBALL_KEY || "";
const FOOTBALL_DATA_KEY = process.env.FOOTBALL_DATA_API_KEY || "";

const API_SPORTS_BASE = "https://v3.football.api-sports.io";
const FOOTBALL_DATA_BASE = "https://api.football-data.org/v4";
const FD = "football-data.org";
const AS = "api-sports";

const CACHE_DIR = path.resolve("data", "football-cache");
const SOURCE_INDEX = path.resolve("data", "fixture-sources.json"); // outside the cache dir on purpose
const MAX_WINDOW_HOURS = 240;
const FD_MIN_GAP_MS = 6500; // free tier: 10 requests/minute
const AS_MIN_GAP_MS = 300;
// Set FOOTBALL_DATA_UNFOLD_GOALS=true only if your plan includes goal events (paid).
const UNFOLD_GOALS = process.env.FOOTBALL_DATA_UNFOLD_GOALS === "true";
const FD_FREE_CODES = new Set(["PL", "PD", "BL1", "SA", "FL1", "CL", "DED", "PPL", "ELC", "BSA", "WC", "EC"]);
for (const c of (process.env.FOOTBALL_DATA_EXTRA_CODES || "").split(",")) {
  if (c.trim()) FD_FREE_CODES.add(c.trim().toUpperCase());
}

if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

let lastFdCall = 0;
let lastAsCall = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Cache (source-tagged) ──────────────────────────────────────────────────

function getCachePath(key) {
  return path.join(CACHE_DIR, `${key.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
}

function readCache(key, maxAgeMs) {
  try {
    const p = getCachePath(key);
    if (!fs.existsSync(p)) return null;
    const j = JSON.parse(fs.readFileSync(p, "utf-8"));
    if (j.source !== FD && j.source !== AS) return null; // ignore anything of unknown origin
    return Date.now() - j.savedAt < maxAgeMs ? j.data : null;
  } catch {
    return null;
  }
}

function writeCache(key, data, source) {
  try {
    fs.writeFileSync(getCachePath(key), JSON.stringify({ source, savedAt: Date.now(), data }), "utf-8");
  } catch (e) {
    console.warn(`[FootballData] cache write failed: ${e.message}`);
  }
}

// ─── Fixture -> provider index (so grading never guesses the provider) ──────

function loadSourceIndex() {
  try {
    return JSON.parse(fs.readFileSync(SOURCE_INDEX, "utf-8"));
  } catch {
    return {};
  }
}

function rememberSources(fixtures) {
  if (fixtures.length === 0) return;
  try {
    const idx = loadSourceIndex();
    for (const f of fixtures) idx[String(f.fixture_id)] = f.source;
    fs.mkdirSync(path.dirname(SOURCE_INDEX), { recursive: true });
    fs.writeFileSync(SOURCE_INDEX, JSON.stringify(idx), "utf-8");
  } catch (e) {
    console.warn(`[FootballData] could not update fixture source index: ${e.message}`);
  }
}

// ─── HTTP clients ───────────────────────────────────────────────────────────

function httpError(label, endpoint, e) {
  const status = e.response?.status;
  const msg = e.response?.data?.message || e.message;
  const err = new Error(`${label} ${endpoint} failed (HTTP ${status ?? "n/a"}): ${msg}`);
  err.status = status;
  return err;
}

async function fdGet(endpoint, params = {}, extraHeaders = {}) {
  if (!FOOTBALL_DATA_KEY) {
    throw new Error("FOOTBALL_DATA_API_KEY is missing from .env. Refusing to use fake data.");
  }
  const wait = lastFdCall + FD_MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastFdCall = Date.now();
  try {
    const resp = await axios.get(`${FOOTBALL_DATA_BASE}${endpoint}`, {
      params,
      headers: { "X-Auth-Token": FOOTBALL_DATA_KEY, ...extraHeaders },
      timeout: 15000,
    });
    return resp.data;
  } catch (e) {
    throw httpError("football-data.org", endpoint, e);
  }
}

async function apiSportsGet(endpoint, params = {}) {
  if (!API_SPORTS_KEY) throw new Error("API_FOOTBALL_KEY is missing from .env.");
  const wait = lastAsCall + AS_MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastAsCall = Date.now();
  try {
    const resp = await axios.get(`${API_SPORTS_BASE}${endpoint}`, {
      params,
      headers: { "x-apisports-key": API_SPORTS_KEY },
      timeout: 15000,
    });
    // API-Football reports many errors inside a 200 response
    const errs = resp.data?.errors;
    if (errs && (Array.isArray(errs) ? errs.length : Object.keys(errs).length)) {
      throw new Error(`api-sports ${endpoint} error: ${JSON.stringify(errs)}`);
    }
    return resp.data;
  } catch (e) {
    if (e.response) throw httpError("api-sports", endpoint, e);
    throw e;
  }
}

// ─── Score helpers ──────────────────────────────────────────────────────────

/** Goals scored in play (including extra time), excluding penalty-shootout goals. */
export function scoreExcludingShootout(score) {
  if (!score) return { home: null, away: null };
  if (score.duration === "PENALTY_SHOOTOUT") {
    const sum = (a, b) => (a ?? 0) + (b ?? 0);
    return {
      home: sum(score.regularTime?.home, score.extraTime?.home),
      away: sum(score.regularTime?.away, score.extraTime?.away),
    };
  }
  return { home: score.fullTime?.home ?? null, away: score.fullTime?.away ?? null };
}

const mapFinished = (leagueCode) => (m) => {
  const { home, away } = scoreExcludingShootout(m.score);
  return {
    fixture_id: m.id,
    league_code: leagueCode,
    kickoff_at: m.utcDate,
    home_team_id: m.homeTeam.id,
    away_team_id: m.awayTeam.id,
    home_goals: home,
    away_goals: away,
    source: FD,
  };
};

// ─── Upcoming fixtures (football-data.org only) ─────────────────────────────

/**
 * Upcoming fixtures in the next `windowHours` for each enabled league that has a
 * football-data.org `code` in the config. A league without a code, or one the
 * plan can't access (HTTP 403/404), is skipped WITH a printed reason. Any other
 * error stops the run.
 */
export async function fetchUpcomingFixtures(leagues = [], windowHours = 24) {
  if (!(windowHours > 0) || windowHours > MAX_WINDOW_HOURS) {
    throw new Error(`windowHours must be between 1 and ${MAX_WINDOW_HOURS}, got ${windowHours}.`);
  }
  const now = new Date();
  const maxKickoff = new Date(now.getTime() + windowHours * 3600 * 1000);
  const out = [];

  for (const league of leagues) {
    if (!league.enabled) continue;
    const code = league.code ? String(league.code).toUpperCase() : null;
    if (!code) {
      console.warn(`[FootballData] Skipping ${league.name}: no football-data.org "code" in config, so there is no history source for it.`);
      continue;
    }
        if (!FD_FREE_CODES.has(code)) {
      console.warn(`[FootballData] Skipping ${league.name} (${code}): not a football-data.org free-tier competition code, so no fixtures or history exist for it.`);
      continue;
    }

    // The window is part of the key so a narrow cached result is never reused for a wide request.
    const cacheKey = `upcoming_fd_${code}_${windowHours}h_${now.toISOString().slice(0, 13)}`;
    let matches = readCache(cacheKey, 10 * 60 * 1000);

    if (!matches) {
      console.log(`[FootballData] Fetching ${league.name} (${code}), next ${windowHours}h...`);
      try {
        const data = await fdGet(`/competitions/${code}/matches`, {
          dateFrom: now.toISOString().slice(0, 10),
          dateTo: maxKickoff.toISOString().slice(0, 10),
          status: "SCHEDULED,TIMED",
        });
        matches = data.matches || [];
        writeCache(cacheKey, matches, FD);
      } catch (e) {
        if ([400, 403, 404].includes(e.status)) {
          console.warn(`[FootballData] Skipping ${league.name} (${code}): ${e.message}`);
          continue;
        }
        throw e;
      }
    }

    for (const m of matches) {
      const kickoff = new Date(m.utcDate);
      if (kickoff < now || kickoff > maxKickoff) continue;
      out.push({
        fixture_id: String(m.id),
        league_id: league.id,
        league_code: code,
        league_name: league.name,
        home_team: m.homeTeam.name,
        away_team: m.awayTeam.name,
        home_team_id: m.homeTeam.id,
        away_team_id: m.awayTeam.id,
        kickoff_at: kickoff.toISOString(),
        hours_to_kickoff: Math.round(((kickoff - now) / 3600000) * 10) / 10,
        odds_key: league.odds_key,
        source: FD,
      });
    }
  }

  out.sort((a, b) => new Date(a.kickoff_at) - new Date(b.kickoff_at));
  rememberSources(out);
  return out;
}

/**
 * Widens the window until matches are found. One fetch for the widest window,
 * then filters locally, so widening costs no extra API calls.
 */
export async function fetchUpcomingFixturesAdaptive(leagues = [], stepsHours = [24, 48, 72, 168]) {
  const steps = [...new Set(stepsHours.map(Number))]
    .filter((h) => Number.isFinite(h) && h > 0)
    .sort((a, b) => a - b);
  if (steps.length === 0) {
    throw new Error("fetchUpcomingFixturesAdaptive needs at least one positive window size (hours).");
  }
  const maxWindow = steps[steps.length - 1];
  if (maxWindow > MAX_WINDOW_HOURS) {
    throw new Error(`Max window ${maxWindow}h is too wide. Use ${MAX_WINDOW_HOURS}h or less.`);
  }

  const all = await fetchUpcomingFixtures(leagues, maxWindow);
  for (const hours of steps) {
    const inWindow = all.filter((f) => f.hours_to_kickoff <= hours);
    if (inWindow.length > 0) {
      return { fixtures: inWindow, windowHoursUsed: hours, widened: hours !== steps[0], maxWindowHours: maxWindow };
    }
  }
  return { fixtures: [], windowHoursUsed: maxWindow, widened: true, maxWindowHours: maxWindow };
}

// ─── Finished matches (history for features) ────────────────────────────────

/** Finished matches (final scores) for a league and date range. */
export async function fetchFinishedMatches(leagueCode, dateFrom, dateTo) {
  const cacheKey = `finished_fd_${leagueCode}_${dateFrom}_${dateTo}`;
  let matches = readCache(cacheKey, 6 * 60 * 60 * 1000);
  if (!matches) {
    const data = await fdGet(`/competitions/${leagueCode}/matches`, { dateFrom, dateTo, status: "FINISHED" });
    matches = data.matches || [];
    writeCache(cacheKey, matches, FD);
  }
  return matches.map(mapFinished(leagueCode));
}

/** Finished matches for one competition season. seasonStartYear 2025 = 2025/26. */
export async function fetchSeasonFinished(leagueCode, seasonStartYear) {
  const cacheKey = `season_fd_${leagueCode}_${seasonStartYear}`;
  let matches = readCache(cacheKey, 24 * 60 * 60 * 1000);
  if (!matches) {
    console.log(`[FootballData] Fetching ${leagueCode} season ${seasonStartYear} (finished)...`);
    const data = await fdGet(`/competitions/${leagueCode}/matches`, { season: seasonStartYear, status: "FINISHED" });
    matches = data.matches || [];
    writeCache(cacheKey, matches, FD);
  }
  return matches.map(mapFinished(leagueCode));
}

// ─── Goal events ────────────────────────────────────────────────────────────

// Ordered H/A goal list from football-data.org's unfolded `goals` (paid plans only).
// Side comes from the change in the running score, so own goals need no special case.
function buildFdEvents(goals = []) {
  const sorted = [...goals].sort(
    (a, b) => (a.minute ?? 0) - (b.minute ?? 0) || (a.injuryTime ?? 0) - (b.injuryTime ?? 0)
  );
  let h = 0, a = 0;
  const events = [];
  for (const g of sorted) {
    const nh = g.score?.home, na = g.score?.away;
    if (nh == null || na == null) continue;
    const side = nh > h ? "H" : na > a ? "A" : null;
    h = nh;
    a = na;
    if (side) events.push({ minute: g.minute, extra: g.injuryTime ?? 0, type: g.type, side });
  }
  return events;
}

/**
 * Ordered goal list from an API-Football fixture object.
 * The result is trusted ONLY if it reproduces the final score. API-Football's
 * own-goal team convention is not something to assume, so both conventions are
 * tried and the one that matches the score is used. If neither matches, or both
 * match with different goal orders, matched=false and the caller must treat the
 * match as having no event data.
 */
export function buildApiSportsEvents(f) {
  const homeId = f.teams?.home?.id;
  const finalH = f.goals?.home;
  const finalA = f.goals?.away;
  if (homeId == null || finalH == null || finalA == null) {
    return { events: [], matched: false, reason: "missing teams or final score" };
  }

  const goals = (f.events || [])
    .filter((ev) => ev.type === "Goal" && ev.detail !== "Missed Penalty")
    .filter((ev) => !/shootout/i.test(ev.comments || ""));

  // Array.prototype.sort is stable, so equal times keep API order.
  goals.sort((a, b) => (a.time?.elapsed ?? 0) - (b.time?.elapsed ?? 0) || (a.time?.extra ?? 0) - (b.time?.extra ?? 0));

  const attempt = (flipOwnGoals) => {
    let h = 0, a = 0;
    const events = [];
    goals.forEach((g, idx) => {
      let side = g.team?.id === homeId ? "H" : "A";
      const own = g.detail === "Own Goal";
      if (own && flipOwnGoals) side = side === "H" ? "A" : "H";
      if (side === "H") h++; else a++;
      events.push({
        minute: g.time?.elapsed ?? 0,
        extra: g.time?.extra ?? 0,
        order_idx: idx,
        side,
        type: own ? "OWN_GOAL" : g.detail === "Penalty" ? "PENALTY" : "REGULAR",
      });
    });
    return { events, ok: h === finalH && a === finalA };
  };

  const flipped = attempt(true);
  const plain = attempt(false);
  if (flipped.ok && plain.ok) {
    const same = flipped.events.every((e, i) => e.side === plain.events[i].side);
    return same
      ? { events: flipped.events, matched: true }
      : { events: [], matched: false, reason: "own-goal convention ambiguous" };
  }
  if (flipped.ok) return { events: flipped.events, matched: true };
  if (plain.ok) return { events: plain.events, matched: true };
  return { events: [], matched: false, reason: "events do not add up to the final score" };
}

/**
 * Finished match result for grading. `source` is the provider that supplied the
 * fixture ("football-data.org" or "api-sports"). If it isn't passed, it is
 * looked up in the fixture index. If neither knows it, this returns null.
 * It never guesses, because the same number is a different match at each provider.
 *
 * events_available is true only when the goal list reproduces the final score.
 * Do not treat an empty events array as "no goals" unless events_available is true.
 */
export async function fetchFinishedFixtureDetails(fixtureId, source = null) {
  const id = String(fixtureId);
  const src = source || loadSourceIndex()[id] || null;
  if (src !== FD && src !== AS) {
    console.warn(`[FootballData] Provider for fixture ${id} is unknown. Refusing to guess. Pass the pick's source.`);
    return null;
  }

  const cacheKey = `finished_${src}_${id}`;
  const cached = readCache(cacheKey, 24 * 60 * 60 * 1000);
  if (cached) return cached;

  try {
    let result;
    if (src === AS) {
      const data = await apiSportsGet("/fixtures", { id });
      const f = data.response?.[0];
      if (!f) return null;
      const status = f.fixture?.status?.short;
      if (!["FT", "AET", "PEN"].includes(status)) return null; // not finished
      const parsed = buildApiSportsEvents(f);
      if (!parsed.matched) console.warn(`[API-Football] Fixture ${id}: events not usable (${parsed.reason}). Falling back to score-only grading.`);
      result = {
        fixture_id: id,
        status,
        home_score: f.goals?.home ?? null,
        away_score: f.goals?.away ?? null,
        events: parsed.events,
        events_available: parsed.matched,
        source: AS,
      };
    } else {
      const m = await fdGet(`/matches/${id}`, {}, UNFOLD_GOALS ? { "X-Unfold-Goals": "true" } : {});
      if (m.status !== "FINISHED") return null;
      const { home, away } = scoreExcludingShootout(m.score);
      const events = UNFOLD_GOALS ? buildFdEvents(m.goals) : [];
      const eventsAvailable =
        UNFOLD_GOALS && Array.isArray(m.goals) && m.goals.length > 0 && m.goals.length === (home ?? -1) + (away ?? -1);
      result = {
        fixture_id: id,
        status: m.score?.duration === "PENALTY_SHOOTOUT" ? "PEN" : m.score?.duration === "EXTRA_TIME" ? "AET" : "FT",
        home_score: home,
        away_score: away,
        events: eventsAvailable ? events : [],
        events_available: eventsAvailable,
        source: FD,
      };
    }
    writeCache(cacheKey, result, src);
    return result;
  } catch (err) {
    console.warn(`[FootballData] Could not fetch finished fixture ${id} (${src}): ${err.message}`);
    return null;
  }
}

/** Exact label from the final score alone (see certainLabel), or null when goal order decides it. */
export const labelFromFinalScore = certainLabel;

export default {
  fetchUpcomingFixtures,
  fetchUpcomingFixturesAdaptive,
  fetchFinishedMatches,
  fetchSeasonFinished,
  fetchFinishedFixtureDetails,
  labelFromFinalScore,
};