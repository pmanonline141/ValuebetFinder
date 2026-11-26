// scripts/football-collect.js  -- one unattended daily cycle. Sends nothing to Telegram.
//   node scripts/football-collect.js
// Optional: COLLECT_WINDOW_HOURS=48 (default) or config.collector.window_hours.
import fs from "fs";
import path from "path";
import { fetchUpcomingFixtures, fetchSeasonFinished } from "../services/football-data-api.js";
import { fetchLeagueOdds, extractMatchOdds } from "../services/odds-api.js";
import { collectOnce } from "../services/football-collector.js";
import { LOG_PATH, RESULTS_PATH } from "../services/football-log.js";

const config = JSON.parse(fs.readFileSync(path.resolve("config", "football-config.json"), "utf-8"));
const windowHours = Number(process.env.COLLECT_WINDOW_HOURS || config.collector?.window_hours || 48);

const started = Date.now();
console.log(`[Collect] ${new Date().toISOString()} starting`);
try {
  const s = await collectOnce({
    config,
    windowHours,
    deps: {
      fetchUpcoming: fetchUpcomingFixtures,
      fetchLeagueOdds,
      extractMatchOdds,
      fetchSeason: fetchSeasonFinished,
    },
  });
  console.log("\n[Collect] Summary");
  console.log(`  fixtures found:      ${s.fixtures}`);
  console.log(`  scored from history: ${s.scored} (skipped ${s.skipped})`);
  for (const r of s.skipReasons) console.log(`    skipped: ${r}`);
  console.log(`  with market odds:    ${s.withOdds} (without: ${s.oddsMissing})`);
  console.log(`  predictions logged:  ${s.logged.appended} new, ${s.logged.skipped} unchanged`);
  console.log(`  results settled:     ${s.settled} (still waiting: ${s.stillPending})`);
  console.log(`  log file:            ${LOG_PATH}`);
  console.log(`  results file:        ${RESULTS_PATH}`);
  console.log(`[Collect] done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
} catch (err) {
  console.error(`[Collect] FAILED: ${err.message}`);
  process.exitCode = 1;
}
