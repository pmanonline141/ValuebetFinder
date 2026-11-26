// scripts/backtest.js
// usage: node scripts/backtest.js BSA            (one league)
//        node scripts/backtest.js PL,PD,BL1,SA,FL1   (several leagues, results pooled)
// optional 2nd argument: warmup matches per league (default 150)
import { fetchSeasonFinished } from "../services/football-data-api.js";
import { runBacktest, summarizeRows, formatReport } from "../services/football-backtest.js";
import { seasonsToLoad } from "../services/football-picks.js";

const CODES = (process.argv[2] || "BSA").split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
const WARMUP = Number(process.argv[3] || 150);

const pooled = [];
let skipped = 0;
for (const code of CODES) {
  let all = [];
  for (const s of seasonsToLoad()) {
    try {
      const ms = await fetchSeasonFinished(code, s);
      console.log(`${code} season ${s}: ${ms.length} finished matches`);
      all = all.concat(ms);
    } catch (e) {
      console.warn(`${code} season ${s} failed: ${e.message}`);
    }
  }
  if (all.length < WARMUP + 50) {
    console.warn(`${code}: only ${all.length} matches, need at least ${WARMUP + 50}. Left out.`);
    continue;
  }
  const r = runBacktest(all, { warmup: WARMUP });
  pooled.push(...r.rows);
  skipped += r.skipped;
  if (CODES.length > 1) console.log(`${code}: scored ${r.n} matches\n`);
  else console.log("\n" + formatReport(`Walk-forward backtest: ${code}`, r));
}

if (CODES.length > 1) {
  if (pooled.length === 0) {
    console.error("No league had enough matches. Stopping.");
    process.exit(1);
  }
  console.log("\n" + formatReport(`Walk-forward backtest, pooled: ${CODES.join(", ")}`, summarizeRows(pooled, { skipped, warmup: WARMUP })));
}