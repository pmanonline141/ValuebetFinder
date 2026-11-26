// services/football-collector.js
// One daily cycle, safe to run unattended. It sends NOTHING to Telegram.
//   1. settle: record final scores for logged fixtures that have finished
//   2. fetch upcoming fixtures, market odds (Under 2.5) and real history
//   3. score every fixture it can and append the snapshots to the prediction log
//
// Data sources are passed in (`deps`), so the whole cycle can be tested offline.

import { scoreFixtures, loadHistory, seasonsToLoad } from "./football-picks.js";
import { LOG_PATH, RESULTS_PATH, readJsonl, appendJsonl, buildLogRecord, appendPredictions, pendingFixtures, settleFromHistory } from "./football-log.js";

/** Margin-free P(Under 2.5) from an odds entry, or null. Never guesses. */
export function readUnder25(entry) {
  if (!entry || entry.has_odds === false) return null;
  const p = entry.under25_fair_prob;
  return typeof p === "number" && p > 0 && p < 1 ? { under25Prob: p } : null;
}

export async function collectOnce({
  config,
  deps,
  now = new Date(),
  windowHours = 48,
  logPath = LOG_PATH,
  resultsPath = RESULTS_PATH,
  log = console,
}) {
  const nowMs = now.getTime();
  const sel = config.selection || {};

  const { rows: logRows } = readJsonl(logPath);
  const { rows: resultRows } = readJsonl(resultsPath);
  const pending = pendingFixtures(logRows, resultRows, nowMs);

  log.log(`[Collect] Fetching fixtures for the next ${windowHours}h...`);
  const fixtures = await deps.fetchUpcoming(config.leagues, windowHours);
  log.log(`[Collect] ${fixtures.length} upcoming fixtures, ${pending.length} logged fixtures awaiting results.`);

  // Market odds, one request per league that has fixtures. A failure is reported, never hidden.
  const marketByFixture = {};
  let oddsMissing = 0;
  for (const league of config.leagues) {
    if (!league.enabled || !league.odds_key) continue;
    const leagueFixtures = fixtures.filter((f) => f.league_id === league.id);
    if (leagueFixtures.length === 0) continue;
    let leagueOdds = null;
    try {
      leagueOdds = await deps.fetchLeagueOdds(league.odds_key);
    } catch (err) {
      log.warn(`[Collect] Odds unavailable for ${league.name}: ${err.message}`);
    }
    for (const f of leagueFixtures) {
      const mk = leagueOdds ? readUnder25(deps.extractMatchOdds(leagueOdds, f.home_team, f.away_team)) : null;
      if (mk) marketByFixture[f.fixture_id] = mk;
      else oddsMissing++;
    }
  }

  // History for leagues with fixtures AND leagues with results still to settle.
  const codes = [...new Set([...fixtures.map((f) => f.league_code), ...pending.map((p) => p.league_code)])];
  const history = await loadHistory(codes, seasonsToLoad(now), deps.fetchSeason, log);

  const { results, stillPending } = settleFromHistory(pending, history, nowMs);
  appendJsonl(resultsPath, results);

  const { scored, skipped } = scoreFixtures(fixtures, history, marketByFixture, {
    minGames: sel.min_data_games ?? 8,
    shrink: sel.shrink_w ?? 0.5,
    marketWeight: sel.market_weight ?? 0.75,
  });
  const records = scored.map((p) => buildLogRecord(p, now.toISOString()));
  const logged = appendPredictions(records, { file: logPath });

  return {
    fixtures: fixtures.length,
    scored: scored.length,
    skipped: skipped.length,
    skipReasons: skipped.slice(0, 5).map((s) => `${s.fixture.home_team} v ${s.fixture.away_team}: ${s.reason}`),
    withOdds: Object.keys(marketByFixture).length,
    oddsMissing,
    logged,
    settled: results.length,
    stillPending: stillPending.length,
  };
}

export default { collectOnce, readUnder25 };
