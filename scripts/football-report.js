// scripts/football-report.js  -- model vs market, from the prediction log and settled results.
//   node scripts/football-report.js
import { readJsonl, LOG_PATH, RESULTS_PATH, pendingFixtures } from "../services/football-log.js";
import { joinPairs, buildComparison, formatComparison } from "../services/football-compare.js";

const log = readJsonl(LOG_PATH);
const res = readJsonl(RESULTS_PATH);
if (log.rows.length === 0) {
  console.log(`No predictions logged yet (looked in ${LOG_PATH}). Run: node scripts/football-collect.js`);
  process.exit(0);
}
const pairs = joinPairs(log.rows, res.rows);
const cmp = buildComparison(pairs);
const pending = pendingFixtures(log.rows, res.rows).length;
console.log(formatComparison(cmp, { logRows: log.rows.length, bad: log.bad + res.bad, pending }));
