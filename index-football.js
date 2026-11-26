// index-football.js
import fs from "fs";
import path from "path";
import pool from "./db/client.js";
import { setupFootballSchema } from "./db/football-schema.js";
import { fetchUpcomingFixturesAdaptive, fetchSeasonFinished } from "./services/football-data-api.js";
import { fetchLeagueOdds, extractMatchOdds } from "./services/odds-api.js";
import { loadHistory, seasonsToLoad, scoreFixtures, selectPicks, MODEL_VERSION } from "./services/football-picks.js";
import { sendPickAlert, sendDailyReport } from "./services/football-alerts.js";
import { settleCompletedPicks } from "./services/football-result-tracker.js";

const configPath = path.resolve("config", "football-config.json");
const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));

const DRY_RUN = process.argv.includes("--dry-run");
const GRADE_ONLY = process.argv.includes("--grade");

// Window steps, narrowest first. Priority: env var > config.scanner.window_steps_hours > defaults.
function getWindowSteps() {
  const raw = process.env.FOOTBALL_WINDOW_STEPS
    ? process.env.FOOTBALL_WINDOW_STEPS.split(",").map(Number)
    : config.scanner.window_steps_hours || [config.scanner.window_hours, 48, 72, 168];
  const steps = [...new Set(raw)].filter((h) => Number.isFinite(h) && h > 0).sort((a, b) => a - b);
  if (steps.length === 0) throw new Error("No valid window steps configured.");
  return steps;
}

// Market cross-check. Reads the margin-free P(Under 2.5) from the odds entry if the
// entry exposes it. If the entry is there but its fields are not recognised, the
// field names are printed once so the adapter can be fixed. It never guesses.
let warnedOddsShape = false;
 function readUnder25(entry, label) {
  if (!entry) return null;
  if (entry.has_odds === false) {
    console.log(`   [Odds] ${label}: not available${entry.reason ? ` (${entry.reason})` : ""}`);
    return null;
  }
  const p = entry.under25_fair_prob;
  if (typeof p === "number" && p > 0 && p < 1) return { under25Prob: p };
  console.warn(`⚠️ [Odds] ${label}: no usable under25_fair_prob. Fields: ${Object.keys(entry).join(", ")}`);
  return null;
}

async function getAlreadyPickedIds(fixtureIds) {
  if (DRY_RUN || !process.env.DATABASE_URL || fixtureIds.length === 0) return new Set();
  try {
    const res = await pool.query(`SELECT fixture_external_id FROM football_picks WHERE fixture_external_id = ANY($1)`, [fixtureIds]);
    return new Set(res.rows.map((r) => String(r.fixture_external_id)));
  } catch (err) {
    console.warn(`[Football-Main] Could not check for duplicate picks: ${err.message}`);
    return new Set();
  }
}

function groupReasons(skipped) {
  const m = new Map();
  for (const s of skipped) {
    const key = s.reason.replace(/^.* has only \d+ /, "a team has only ").replace(/\d+/g, "N");
    m.set(key, (m.get(key) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

async function main() {
  const startTime = Date.now();
  const steps = getWindowSteps();

  console.log("=================================================================");
  console.log("⚽ FOOTBALL 3-IN-A-ROW PREDICTION BOT");
  console.log(`📅 ${new Date().toISOString()} | Window: ${steps[0]}h, widening up to ${steps[steps.length - 1]}h if empty`);
  console.log(`🧠 Model ${MODEL_VERSION}: Poisson goal sequences, team effects shrunk to w=${config.selection?.shrink_w ?? 0.5}, goal total anchored to the Under 2.5 market when odds exist`);
  if (DRY_RUN) console.log("🧪 DRY-RUN MODE: real data, output to console only (no Telegram/DB writes)");
  console.log("=================================================================\n");

  try {
    if (!DRY_RUN && process.env.DATABASE_URL) {
      await setupFootballSchema().catch((err) => console.warn(`[Football-Main] Schema init notice: ${err.message}`));
    }

    console.log("[Step 1] Checking and grading completed matches...");
    const settlement = await settleCompletedPicks(DRY_RUN);
    if (GRADE_ONLY) {
      console.log(`✅ Grading complete: Settled ${settlement.settledCount} matches.`);
      return;
    }

    console.log(`\n[Step 2] Scanning upcoming fixtures (${steps[0]}h, widening if empty)...`);
    const { fixtures: upcoming, windowHoursUsed, widened } = await fetchUpcomingFixturesAdaptive(config.leagues, steps);

    if (upcoming.length === 0) {
      console.log(`ℹ️ No matches in any window up to ${windowHoursUsed}h. No picks today. (Leagues may be on a break.)`);
      return;
    }
    if (widened) console.log(`ℹ️ No matches in the first ${steps[0]}h. Widened to ${windowHoursUsed}h.`);
    const leaguesWithMatches = [...new Set(upcoming.map((m) => m.league_name))];
    console.log(`✅ Found ${upcoming.length} upcoming matches within ${windowHoursUsed}h in: ${leaguesWithMatches.join(", ")}`);
    for (const m of upcoming) {
      console.log(`   • [${m.fixture_id}] ${m.home_team} v ${m.away_team} | ${m.league_name} | ${m.kickoff_at} (in ${m.hours_to_kickoff}h)`);
    }

    // Market odds, only for leagues that have matches (saves quota). Optional: failure is shown, not hidden.
    console.log("\n[Step 3] Fetching market odds & Under 2.5 totals (The Odds API)...");
    const marketByFixture = {};
    for (const league of config.leagues) {
      if (!league.enabled || !league.odds_key) continue;
      const leagueMatches = upcoming.filter((m) => m.league_id === league.id);
      if (leagueMatches.length === 0) continue;
      let leagueOdds = null;
      try {
        leagueOdds = await fetchLeagueOdds(league.odds_key);
      } catch (err) {
        console.warn(`⚠️ Odds unavailable for ${league.name}: ${err.message}. Fair odds only.`);
      }
      for (const m of leagueMatches) {
        const entry = leagueOdds ? extractMatchOdds(leagueOdds, m.home_team, m.away_team) : null;
        const mk = readUnder25(entry, `${m.home_team} v ${m.away_team}`);
        if (mk) marketByFixture[m.fixture_id] = mk;
      }
    }

    // Real history, only for leagues that have matches in the window.
    console.log("\n[Step 4] Loading real match history and scoring...");
    const codes = [...new Set(upcoming.map((m) => m.league_code))];
    const history = await loadHistory(codes, seasonsToLoad(), fetchSeasonFinished);
    for (const c of codes) console.log(`   ${c}: ${history[c].length} finished matches loaded`);

    const sel = config.selection || {};
    const { scored, skipped } = scoreFixtures(upcoming, history, marketByFixture, {
      minGames: sel.min_data_games ?? 8,
      shrink: sel.shrink_w ?? 0.5,
      marketWeight: sel.market_weight ?? 0.75,
    });
    for (const s of skipped) {
      console.log(`   ⏭️ SKIPPED [${s.fixture.fixture_id}] ${s.fixture.home_team} v ${s.fixture.away_team}: ${s.reason}`);
    }

    const candidates = selectPicks(scored, {
      maxPicks: sel.max_picks_target ?? 10,
      minPNo: sel.min_calibrated_prob ?? 0,
      minTier: sel.min_tier ?? "MEDIUM",
      requireMarket: sel.require_market ?? true,
      minHoursToKickoff: sel.min_hours_to_kickoff ?? 1,
    });
    const already = await getAlreadyPickedIds(candidates.map((p) => p.fixture_id));
    const picks = candidates.filter((p) => !already.has(String(p.fixture_id)));
    if (already.size > 0) console.log(`ℹ️ Skipped ${candidates.length - picks.length} pick(s) already sent earlier.`);

    console.log(`📊 Fixtures ${upcoming.length} | scored ${scored.length} | skipped ${skipped.length} | picks ${picks.length}`);
    if (scored.length > 0) {
      console.log("   All scored matches (for transparency):");
      for (const p of scored) {
        console.log(
        `   - ${p.match_name}: P(NO) ${(p.calibrated_prob_no * 100).toFixed(1)}% vs base ${(p.base_pno * 100).toFixed(1)}% | ${p.confidence} | ` +
          (p.anchored
            ? `market-anchored (model alone ${(p.pno_model_only * 100).toFixed(1)}%, goals ${p.model_total.toFixed(2)} vs market ${p.market_total.toFixed(2)})`
            : "no market odds: model only")
      );
      }
    }

    console.log("\n=================================================================");
    console.log(`🎯 ${picks.length} FOOTBALL PICK(S) (next ${windowHoursUsed}h)`);
    console.log("=================================================================");
    if (picks.length === 0) console.log("No match cleared the thresholds. No picks to send.");

    let alertsSent = 0;
    for (let i = 0; i < picks.length; i++) {
      const pick = picks[i];
      console.log(`\n#${i + 1} ${pick.match_name} (${pick.league_name}) [fixture ${pick.fixture_id}]`);
      const res = await sendPickAlert(pick, DRY_RUN);
      if (res.sent) alertsSent++;

      if (!DRY_RUN && process.env.DATABASE_URL) {
        await pool
          .query(
            `INSERT INTO football_picks (
              fixture_external_id, match_name, league_name, kickoff_at,
              calibrated_prob_no, fair_odds, market_odds, market_fair_prob,
              under25_implied_prob, edge_pct, ev_pct, composite_score,
              stars, confidence, top_drivers, alerted_telegram, alerted_at, model_version
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW(),$17)
            ON CONFLICT DO NOTHING`,
            [
              pick.fixture_id, pick.match_name, pick.league_name, pick.kickoff_at,
              pick.calibrated_prob_no, pick.fair_odds, pick.market.market_odds_no,
              pick.market.under25_floor, pick.market.under25_floor, pick.market.edge_pct, pick.market.ev_pct,
              pick.composite_score, pick.stars, pick.confidence, JSON.stringify(pick.drivers),
              true, MODEL_VERSION,
            ]
          )
          .catch((err) => console.warn(`[Football-DB] Pick save warning: ${err.message}`));
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    console.log("\n[Step 5] Compiling Daily Report...");
    const runtime = ((Date.now() - startTime) / 1000).toFixed(1);
    await sendDailyReport(
      {
        runtime,
        windowHoursUsed,
        fixturesFound: upcoming.length,
        scored: scored.length,
        skipped: skipped.length,
        skipReasons: groupReasons(skipped),
        picksSelected: picks.length,
        alertsSent,
        topPick: picks[0] || null,
        live: null, // live record is shown only once the result tracker reports graded picks
        dryRun: DRY_RUN,
      },
      DRY_RUN
    );

    console.log("\n=================================================================");
    console.log(DRY_RUN ? `✅ Dry run complete in ${runtime}s. Picks selected: ${picks.length}. Nothing sent.` : `✅ Run complete in ${runtime}s. Alerts sent: ${alertsSent}`);
    console.log("=================================================================\n");
  } catch (err) {
    console.error("❌ Fatal Bot Error:", err.message);
    console.error(err.stack);
    process.exitCode = 1;
  } finally {
    if (!DRY_RUN && process.env.DATABASE_URL) await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});