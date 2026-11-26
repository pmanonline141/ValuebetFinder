// scripts/smoke-history.js  -- usage: node scripts/smoke-history.js PL
import { fetchSeasonFinished } from "../services/football-data-api.js";
import { buildMatchContext, leagueRates } from "../services/football-history.js";

const CODE = process.argv[2] || "PL";
const SEASONS = [2025, 2026]; // previous and current season start years

let all = [];
for (const s of SEASONS) {
  try {
    const ms = await fetchSeasonFinished(CODE, s);
    console.log(`${CODE} season ${s}: ${ms.length} finished matches`);
    all = all.concat(ms);
  } catch (e) {
    console.warn(`Season ${s} failed: ${e.message}`);
  }
}
if (all.length === 0) {
  console.error("No data fetched. Stopping.");
  process.exit(1);
}
all.sort((a, b) => new Date(a.kickoff_at) - new Date(b.kickoff_at));

const r = leagueRates(all);
console.log(
  `\nLeague: ${r.games} games | avg goals ${r.avgTotal.toFixed(2)} | ` +
  `certain NO >= ${(r.noLowerBound * 100).toFixed(1)}% | certain YES >= ${(r.yesLowerBound * 100).toFixed(1)}%`
);

for (const m of all.slice(-5)) {
  const fixture = {
    fixture_id: m.fixture_id,
    kickoff_at: m.kickoff_at,
    home_team_id: m.home_team_id,
    away_team_id: m.away_team_id,
    home_team: `team ${m.home_team_id}`,
    away_team: `team ${m.away_team_id}`,
  };
  const c = buildMatchContext(all, fixture);
  console.log(`\nMatch ${m.fixture_id} (${m.kickoff_at}) actual ${m.home_goals}-${m.away_goals}`);
  if (c.skip) {
    console.log(`  SKIPPED: ${c.reason}`);
    continue;
  }
  console.log(`  xG ${c.lamH.toFixed(2)} v ${c.lamA.toFixed(2)} | P(NO) ${(c.pNo * 100).toFixed(1)}%`);
  console.log(`  form ${c.formHome} / ${c.formAway} | rest ${c.restHome}d / ${c.restAway}d`);
  console.log(`  ${c.h2hText}`);
  c.drivers.forEach((d) => console.log(`  [${d.dir}] ${d.text}`));
}