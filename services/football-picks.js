 // services/football-picks.js
// Turns upcoming fixtures + real finished-match history into ranked picks.
// Nothing here has a default that looks like data: a match with too little
// history is SKIPPED with a reason, never scored.
//
// IMPORTANT: the probability is a shrunk Poisson estimate (optionally anchored to the
// market's goal total). It has NOT been shown to be calibrated for the full target.
// Tiers below are heuristics, not validated.

import { buildMatchContext, buildDrivers, pNoRun3 } from "./football-history.js";
import { anchorToMarket } from "./football-market.js";

export const MODEL_VERSION = "v_football_2.1";
const TIER_ORDER = ["LOW", "MEDIUM", "HIGH", "ELITE"];
const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));

/** Season start years to load. Calendar-year leagues (Brazil) and Aug-May leagues both covered. */
export function seasonsToLoad(now = new Date()) {
  const y = now.getUTCFullYear();
  return now.getUTCMonth() >= 6 ? [y, y - 1] : [y, y - 1, y - 2];
}

/**
 * Loads finished matches per league code. A season that fails is logged loudly and
 * left out; the caller then skips matches that don't have enough history.
 */
export async function loadHistory(codes, seasons, fetchSeason, log = console) {
  const out = {};
  for (const code of codes) {
    let all = [];
    for (const s of seasons) {
      try {
        all = all.concat(await fetchSeason(code, s));
      } catch (e) {
        log.warn(`[History] ${code} season ${s} unavailable: ${e.message}`);
      }
    }
    out[code] = all;
  }
  return out;
}

/** Heuristic tiering from how far the probability sits above the league's own baseline. */
export function assessContext(ctx, market = null, opts = {}) {
  const { liftMedium = 0.03, liftHigh = 0.06, liftElite = 0.09, minReliability = 0.3 } = opts;
  const base = pNoRun3(ctx.league.avgHome, ctx.league.avgAway); // P(NO) at league-average scoring
  const lift = ctx.pNo - base;
  const reliability = clamp((ctx.dataGames - 8) / 22); // 8 games -> 0, 30+ games -> 1
  const flags = [];

  let marketScore = 0.5; // neutral when there are no odds
  if (market && typeof market.under25Prob === "number") {
    // Every Under 2.5 match is a NO, so P(NO) can never be below P(Under 2.5).
    if (ctx.pNo + 0.02 < market.under25Prob) {
      flags.push("model P(NO) is below the market's Under 2.5 probability, which is impossible");
      marketScore = 0;
    } else {
      marketScore = 1;
    }
  }

  let tier = "LOW";
  if (reliability >= minReliability) {
    if (lift >= liftElite) tier = "ELITE";
    else if (lift >= liftHigh) tier = "HIGH";
    else if (lift >= liftMedium) tier = "MEDIUM";
  }
  const starsByTier = { LOW: 2, MEDIUM: 3, HIGH: 4, ELITE: 5 };
  const stars = Math.max(1, starsByTier[tier] - (tier !== "LOW" && reliability < 0.6 ? 1 : 0));
  const score = Math.round(100 * (0.55 * clamp(lift / 0.1) + 0.3 * reliability + 0.15 * marketScore));
  return { base, lift, reliability, tier, stars, score, flags };
}

function toPick(fx, ctx, a, market, final, anchor, drivers) {
  return {
    fixture_id: fx.fixture_id,
    source: fx.source,
    match_name: `${fx.home_team} vs ${fx.away_team}`,
    home_team: fx.home_team,
    away_team: fx.away_team,
    league_name: fx.league_name,
    league_code: fx.league_code,
    kickoff_at: fx.kickoff_at,
    hours_to_kickoff: fx.hours_to_kickoff,
    // Field name kept for the DB insert. The value is NOT validated as calibrated.
    calibrated_prob_no: final.pNo,
    fair_odds: Math.round((1 / final.pNo) * 100) / 100,
    composite_score: a.score,
    stars: a.stars,
    confidence: a.tier,
    flags: a.flags,
    drivers,
    form_home: ctx.formHome,
    form_away: ctx.formAway,
    h2h_text: ctx.h2hText,
    xg: { home: final.lamH, away: final.lamA },
    anchored: !!anchor,
    pno_model_only: ctx.pNo,
    model_total: ctx.lamH + ctx.lamA,
    market_total: anchor ? anchor.marketTotal : null,
    rest_days: { home: ctx.restHome, away: ctx.restAway },
    data_games: ctx.dataGames,
    base_pno: a.base,
    lift: a.lift,
    market: {
      has_odds: !!market && typeof market.under25Prob === "number",
      under25_floor: market?.under25Prob ?? null,
      market_odds_no: null,
      edge_pct: null,
      ev_pct: null,
    },
    model_version: MODEL_VERSION,
  };
}

/** Scores every fixture it can; returns the rest as skipped with a reason. */
export function scoreFixtures(fixtures, historyByCode, marketByFixture = {}, opts = {}) {
  const scored = [];
  const skipped = [];
  for (const fx of fixtures) {
    const hist = historyByCode[fx.league_code];
    if (!hist || hist.length === 0) {
      skipped.push({ fixture: fx, reason: `no finished-match history loaded for ${fx.league_code}` });
      continue;
    }
    const ctx = buildMatchContext(hist, fx, { minGames: opts.minGames ?? 8, shrink: opts.shrink ?? 0.5 });
    if (ctx.skip) {
      skipped.push({ fixture: fx, reason: ctx.reason });
      continue;
    }
    const market = marketByFixture[fx.fixture_id] || null;

    // Final goal rates: the shrunk model, with the total anchored to the market when odds exist.
    let final = { pNo: ctx.pNo, lamH: ctx.lamH, lamA: ctx.lamA };
    let anchor = null;
    if (market && typeof market.under25Prob === "number") {
      anchor = anchorToMarket(ctx.lamH, ctx.lamA, market.under25Prob, opts.marketWeight ?? 0.75);
      if (anchor) final = { pNo: anchor.pNo, lamH: anchor.lamH, lamA: anchor.lamA };
    }

    const drivers = buildDrivers({
      lamH: final.lamH, lamA: final.lamA,
      profH: ctx.profH, profA: ctx.profA,
      restHome: ctx.restHome, restAway: ctx.restAway,
    });
    const assessed = assessContext({ ...ctx, pNo: final.pNo }, market, opts);
    scored.push(toPick(fx, ctx, assessed, market, final, anchor, drivers));
  }
  return { scored, skipped };
}

/**
 * Never pads: returns only picks at or above minTier, with no flags, P(NO) >= minPNo,
 * and (optionally) market-anchored and not too close to kickoff.
 * May return fewer than maxPicks, or none.
 */
export function selectPicks(
  scored,
  { maxPicks = 10, minPNo = 0, minTier = "MEDIUM", requireMarket = false, minHoursToKickoff = 0, now = Date.now() } = {}
) {
  const min = TIER_ORDER.indexOf(minTier);
  return scored
    .filter(
      (p) =>
        TIER_ORDER.indexOf(p.confidence) >= min &&
        p.calibrated_prob_no >= minPNo &&
        p.flags.length === 0 &&
        (!requireMarket || p.anchored) &&
        (minHoursToKickoff <= 0 || (new Date(p.kickoff_at).getTime() - now) / 3600000 >= minHoursToKickoff)
    )
    .sort((a, b) => b.composite_score - a.composite_score || b.calibrated_prob_no - a.calibrated_prob_no)
    .slice(0, maxPicks);
}

export default { seasonsToLoad, loadHistory, assessContext, scoreFixtures, selectPicks, MODEL_VERSION };