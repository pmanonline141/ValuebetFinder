// scripts/apply-patch.mjs  -- usage: node scripts/apply-patch.mjs
// Applies the shrinkage / market-anchoring / kickoff-filter edits to existing files.
// Every "find" text must occur EXACTLY once. If any check fails, NOTHING is written.
// Edits already applied are detected and skipped, so running it twice is safe.

import fs from "fs";
import path from "path";

const L = (...lines) => lines.join("\n");

const edits = [
  // ---------------------------------------------------------------- history
  {
    file: "services/football-history.js",
    done: "shrink = 1 } = {}) {",
    find: "export function buildMatchContext(matches, fixture, { minGames = 8, formWindow = 5 } = {}) {",
    replace: "export function buildMatchContext(matches, fixture, { minGames = 8, formWindow = 5, shrink = 1 } = {}) {",
  },
  {
    file: "services/football-history.js",
    done: "const w = Math.min(1, Math.max(0, shrink));",
    find: L(
      "  const restHome = restDays(tmH, asOf), restAway = restDays(tmA, asOf);",
      "  const h2h = headToHead(prior, hId, aId, asOf, { leagueAvgTotal: base.avgTotal });",
      "  return {",
      "    skip: false,",
      "    pNo: pNoRun3(xg.lamH, xg.lamA),",
      "    lamH: xg.lamH,",
      "    lamA: xg.lamA,"
    ),
    replace: L(
      "  // Shrink expected goals toward the league average: lamNew = base + w * (lam - base).",
      "  // w = 1 is the raw model; w = 0 ignores the teams. The backtest supports about 0.5.",
      "  const w = Math.min(1, Math.max(0, shrink));",
      "  const lamH = base.avgHome + w * (xg.lamH - base.avgHome);",
      "  const lamA = base.avgAway + w * (xg.lamA - base.avgAway);",
      "",
      "  const restHome = restDays(tmH, asOf), restAway = restDays(tmA, asOf);",
      "  const h2h = headToHead(prior, hId, aId, asOf, { leagueAvgTotal: base.avgTotal });",
      "  return {",
      "    skip: false,",
      "    pNo: pNoRun3(lamH, lamA),",
      "    lamH,",
      "    lamA,",
      "    shrink: w,"
    ),
  },
  {
    file: "services/football-history.js",
    done: "drivers: buildDrivers({ lamH, lamA, profH, profA, restHome, restAway }),",
    find: "    drivers: buildDrivers({ lamH: xg.lamH, lamA: xg.lamA, profH, profA, restHome, restAway }),",
    replace: "    drivers: buildDrivers({ lamH, lamA, profH, profA, restHome, restAway }),",
  },

  // --------------------------------------------------------------- backtest
  {
    file: "services/football-backtest.js",
    done: "shrink: 1 }); // raw model",
    find: "const ctx = buildMatchContext(ms, fixture, { minGames });",
    replace: "const ctx = buildMatchContext(ms, fixture, { minGames, shrink: 1 }); // raw model; shrinkage is evaluated separately",
  },
  {
    file: "services/football-backtest.js",
    done: "bestClearW",
    find: L(
      "  const best = out.reduce((a, b) => (b.loss < a.loss ? b : a));",
      "  return { curve: out, bestW: best.w, bestBeatsZero: best.w > 0 && best.ci.hi < 0 };"
    ),
    replace: L(
      "  const best = out.reduce((a, b) => (b.loss < a.loss ? b : a));",
      "  const clear = out.filter((c) => c.w > 0 && c.ci.hi < 0); // weights whose whole CI is below w = 0",
      "  const bestClear = clear.length ? clear.reduce((a, b) => (b.loss < a.loss ? b : a)) : null;",
      "  return { curve: out, bestW: best.w, bestBeatsZero: best.w > 0 && best.ci.hi < 0, bestClearW: bestClear ? bestClear.w : null };"
    ),
  },
  {
    file: "services/football-backtest.js",
    done: "const sh = r.shrinkage;",
    find: L(
      "  L.push(",
      "    r.shrinkage.bestW === 0",
      '      ? "=> Best is w = 0: the team information adds nothing detectable over the league average."',
      '      : `=> Lowest loss at w = ${r.shrinkage.bestW}` + (r.shrinkage.bestBeatsZero ? " and the gain over w = 0 is statistically clear (chosen in-sample, so optimistic)." : ", but the gain over w = 0 is NOT statistically clear.")',
      "  );"
    ),
    replace: L(
      "  const sh = r.shrinkage;",
      "  if (sh.bestClearW != null) {",
      '    L.push(`=> Statistically clear gain over w = 0 at w = ${sh.bestClearW}` + (sh.bestW !== sh.bestClearW ? ` (lowest loss overall is at w = ${sh.bestW}, but its own interval includes 0)` : "") + ". Chosen in-sample, so optimistic.");',
      "  } else if (sh.bestW === 0) {",
      '    L.push("=> Best is w = 0: the team information adds nothing detectable over the league average.");',
      "  } else {",
      '    L.push(`=> Lowest loss at w = ${sh.bestW}, but no weight shows a statistically clear gain over w = 0.`);',
      "  }"
    ),
  },

  // ----------------------------------------------------------------- alerts
  {
    file: "services/football-alerts.js",
    done: "pick.anchored",
    find: L(
      "  if (pick.market?.has_odds) {",
      "    lines.push(`🏦 Market Under 2.5: ${pct(pick.market.under25_floor)} (floor for P(NO))`);",
      "  } else {",
      '    lines.push("🏦 Market odds: not available (fair odds only)");',
      "  }",
      "  lines.push(`⚙️ Expected goals: ${pick.xg.home.toFixed(2)} – ${pick.xg.away.toFixed(2)}`);"
    ),
    replace: L(
      "  if (pick.anchored) {",
      "    lines.push(`🏦 Market Under 2.5: ${pct(pick.market.under25_floor)} → implies ${pick.market_total.toFixed(2)} goals (model alone: ${pick.model_total.toFixed(2)})`);",
      "    lines.push(`⚙️ Goals used (anchored to market): ${pick.xg.home.toFixed(2)} – ${pick.xg.away.toFixed(2)}`);",
      "    lines.push(`📉 Model alone said ${pct(pick.pno_model_only)}`);",
      "  } else {",
      '    lines.push("🏦 Market odds: not available (model only, not eligible as a pick)");',
      "    lines.push(`⚙️ Expected goals (model only): ${pick.xg.home.toFixed(2)} – ${pick.xg.away.toFixed(2)}`);",
      "  }"
    ),
  },

  // ------------------------------------------------------------------ index
  {
    file: "index-football.js",
    done: "shrink: sel.shrink_w ?? 0.5",
    find: "const { scored, skipped } = scoreFixtures(upcoming, history, marketByFixture, { minGames: sel.min_data_games ?? 8 });",
    replace: L(
      "const { scored, skipped } = scoreFixtures(upcoming, history, marketByFixture, {",
      "      minGames: sel.min_data_games ?? 8,",
      "      shrink: sel.shrink_w ?? 0.5,",
      "      marketWeight: sel.market_weight ?? 0.75,",
      "    });"
    ),
  },
  {
    file: "index-football.js",
    done: "requireMarket: sel.require_market",
    find: L('      minTier: sel.min_tier ?? "MEDIUM",', "    });"),
    replace: L(
      '      minTier: sel.min_tier ?? "MEDIUM",',
      "      requireMarket: sel.require_market ?? true,",
      "      minHoursToKickoff: sel.min_hours_to_kickoff ?? 1,",
      "    });"
    ),
  },
  {
    file: "index-football.js",
    done: "team effects shrunk to w=",
    find: "console.log(`🧠 Model ${MODEL_VERSION}: exact Poisson goal-sequence probability from real match history`);",
    replace: "console.log(`🧠 Model ${MODEL_VERSION}: Poisson goal sequences, team effects shrunk to w=${config.selection?.shrink_w ?? 0.5}, goal total anchored to the Under 2.5 market when odds exist`);",
  },
  {
    file: "index-football.js",
    done: "market-anchored (model alone",
    find: "console.log(`   - ${p.match_name}: P(NO) ${(p.calibrated_prob_no * 100).toFixed(1)}% vs base ${(p.base_pno * 100).toFixed(1)}% | ${p.confidence} | xG ${p.xg.home.toFixed(2)}-${p.xg.away.toFixed(2)}`);",
    replace: L(
      "console.log(",
      "        `   - ${p.match_name}: P(NO) ${(p.calibrated_prob_no * 100).toFixed(1)}% vs base ${(p.base_pno * 100).toFixed(1)}% | ${p.confidence} | ` +",
      "          (p.anchored",
      "            ? `market-anchored (model alone ${(p.pno_model_only * 100).toFixed(1)}%, goals ${p.model_total.toFixed(2)} vs market ${p.market_total.toFixed(2)})`",
      '            : "no market odds: model only")',
      "      );"
    ),
  },
];

// Appended tests (only if the file exists and does not already contain the marker).
const appends = [
  {
    file: "tests/football-history.test.js",
    marker: "shrink pulls expected goals toward the league average",
    text: L(
      "",
      'test("shrink pulls expected goals toward the league average: w=0 gives the baseline, w=1 the raw model", () => {',
      "  const ms = makeLeague();",
      "  const asOf = new Date(Date.UTC(2027, 0, 1)).toISOString();",
      '  const f = { fixture_id: 1, kickoff_at: asOf, home_team_id: 1, away_team_id: 8, home_team: "A", away_team: "H" };',
      "  const raw = buildMatchContext(ms, f, { shrink: 1 });",
      "  const half = buildMatchContext(ms, f, { shrink: 0.5 });",
      "  const zero = buildMatchContext(ms, f, { shrink: 0 });",
      "  assert.equal(raw.lamH, buildMatchContext(ms, f).lamH);",
      "  assert.ok(Math.abs(zero.pNo - pNoRun3(zero.league.avgHome, zero.league.avgAway)) < 1e-12);",
      "  assert.ok(Math.abs(half.lamH - (zero.lamH + raw.lamH) / 2) < 1e-12);",
      "  assert.ok(Math.abs(half.pNo - raw.pNo) < Math.abs(zero.pNo - raw.pNo));",
      "});",
      ""
    ),
  },
];

// ------------------------------------------------------------------ engine
const root = process.cwd();
const eol = {}; // remembers each file's line ending (Windows files use CRLF) and writes it back unchanged
const read = (f) => {
  const raw = fs.readFileSync(path.join(root, f), "utf-8");
  eol[f] = raw.includes("\r\n") ? "\r\n" : "\n";
  return raw.replace(/\r\n/g, "\n");
};
const write = (f, text) => fs.writeFileSync(path.join(root, f), eol[f] === "\r\n" ? text.replace(/\n/g, "\r\n") : text);
const content = {};
const problems = [];
const log = [];

for (const e of edits) {
  if (!(e.file in content)) {
    try {
      content[e.file] = read(e.file);
    } catch {
      problems.push(`${e.file}: file not found (run this from the project folder)`);
      content[e.file] = null;
    }
  }
  const text = content[e.file];
  if (text == null) continue;
  if (text.includes(e.done) && !text.includes(e.find)) {
    log.push(`skip (already applied): ${e.file} :: ${e.done.slice(0, 50)}`);
    continue;
  }
  const count = text.split(e.find).length - 1;
  if (count !== 1) {
    problems.push(`${e.file}: expected the text below exactly once, found ${count} times:\n${e.find.split("\n")[0]} ...`);
    continue;
  }
  content[e.file] = text.replace(e.find, () => e.replace);
  log.push(`edit: ${e.file} :: ${e.done.slice(0, 50)}`);
}

const appendsToWrite = [];
for (const a of appends) {
  try {
    const text = read(a.file);
    if (text.includes(a.marker)) log.push(`skip (already present): ${a.file} test`);
    else appendsToWrite.push({ file: a.file, text: text + a.text });
  } catch {
    log.push(`skip: ${a.file} not found`);
  }
}

if (problems.length) {
  console.error("PATCH NOT APPLIED. Nothing was written.\n");
  for (const p of problems) console.error(" - " + p);
  console.error("\nSend me the lines above and the current version of the file named.");
  process.exit(1);
}
for (const [file, text] of Object.entries(content)) if (text != null) write(file, text);
for (const a of appendsToWrite) {
  write(a.file, a.text);
  log.push(`append: ${a.file} test`);
}
console.log(log.join("\n"));
console.log("\nPatch applied.");
