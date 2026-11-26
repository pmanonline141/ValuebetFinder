 // services/football-history.js
// Leak-free features computed ONLY from real finished matches.
// Rule: if there is not enough history, return null / { skip: true, reason }.
// Never substitute a default that looks like data.
//
// Match shape (from fetchFinishedMatches):
// { fixture_id, kickoff_at, home_team_id, away_team_id, home_goals, away_goals }

const DAY = 86400000;
const ts = (d) => new Date(d).getTime();

/**
 * Exact label from the FINAL SCORE alone, or null when goal order decides it.
 * A 3-in-a-row is a run of 3 identical letters in the H/A goal sequence.
 *  - Both teams <= 2 goals: no run of 3 is possible            -> "NO"
 *  - One team's goals can't be split by the other's into groups
 *    of <= 2 (g > 2*(k+1)): a run is unavoidable               -> "YES"
 *  - Anything else (3-1, 3-2, 4-2, ...) depends on the order   -> null
 */
export function certainLabel(home, away) {
  if (!Number.isInteger(home) || !Number.isInteger(away)) return null;
  if (home <= 2 && away <= 2) return "NO";
  if (home > 2 * (away + 1) || away > 2 * (home + 1)) return "YES";
  return null;
}

/** Finished matches strictly BEFORE asOf with valid scores, oldest first (leakage guard). */
export function priorTo(matches, asOf) {
  const cut = ts(asOf);
  return matches
    .filter(
      (m) =>
        ts(m.kickoff_at) < cut &&
        Number.isInteger(m.home_goals) &&
        Number.isInteger(m.away_goals)
    )
    .sort((a, b) => ts(a.kickoff_at) - ts(b.kickoff_at));
}

/** One team's matches from its own perspective, oldest first. */
export function teamMatches(matches, teamId) {
  const out = [];
  for (const m of matches) {
    if (m.home_team_id === teamId)
      out.push({ date: m.kickoff_at, venue: "H", gf: m.home_goals, ga: m.away_goals, opp: m.away_team_id });
    else if (m.away_team_id === teamId)
      out.push({ date: m.kickoff_at, venue: "A", gf: m.away_goals, ga: m.home_goals, opp: m.home_team_id });
  }
  return out;
}

/** Last n results as bars, or null if fewer than n matches exist. */
export function formBars(tm, n = 5) {
  const last = tm.slice(-n);
  if (last.length < n) return null;
  return last.map((g) => (g.gf > g.ga ? "✅" : g.gf === g.ga ? "➖" : "❌")).join("");
}

/** Scoring profile over the given matches, or null if fewer than minGames. */
export function teamProfile(tm, { minGames = 8 } = {}) {
  const n = tm.length;
  if (n < Math.max(minGames, 2)) return null;
  const mean = (f) => tm.reduce((a, g) => a + f(g), 0) / n;
  const totals = tm.map((g) => g.gf + g.ga);
  const meanT = totals.reduce((a, b) => a + b, 0) / n;
  const varT = totals.reduce((a, b) => a + (b - meanT) ** 2, 0) / (n - 1);
  return {
    games: n,
    gf: mean((g) => g.gf),
    ga: mean((g) => g.ga),
    cleanSheetRate: mean((g) => (g.ga === 0 ? 1 : 0)),
    failedToScoreRate: mean((g) => (g.gf === 0 ? 1 : 0)),
    under25Rate: mean((g) => (g.gf + g.ga <= 2 ? 1 : 0)),
    totalGoalsVar: varT,
    // Streaks that are PROVABLE from the final score alone (see certainLabel).
    // Goal order is not available on the free plan, so this is a lower bound.
    provableStreakRate: mean((g) => (certainLabel(g.gf, g.ga) === "YES" ? 1 : 0)),
  };
}

/** League-level rates from final scores, with honest bounds on the target. */
export function leagueRates(matches) {
  const n = matches.length;
  if (n === 0) return null;
  let h = 0, a = 0, certainNo = 0, certainYes = 0;
  for (const m of matches) {
    h += m.home_goals;
    a += m.away_goals;
    const lab = certainLabel(m.home_goals, m.away_goals);
    if (lab === "NO") certainNo++;
    else if (lab === "YES") certainYes++;
  }
  return {
    games: n,
    avgHome: h / n,
    avgAway: a / n,
    avgTotal: (h + a) / n,
    noLowerBound: certainNo / n, // matches that are certainly NO
    yesLowerBound: certainYes / n, // matches that are certainly YES
    noUpperBound: 1 - certainYes / n,
  };
}

/**
 * Time-decayed multiplicative attack/defence ratings with shrinkage toward 1.
 * att > 1 scores more than average; def > 1 concedes more than average.
 */
export function fitStrengths(matches, asOf, { halfLifeDays = 240, iters = 30, priorGoals = 6, minMatches = 30 } = {}) {
  const ms = priorTo(matches, asOf);
  if (ms.length < minMatches) return null;
  const now = ts(asOf);
  const w = (m) => Math.pow(0.5, (now - ts(m.kickoff_at)) / DAY / halfLifeDays);

  let W = 0, H = 0, A = 0;
  for (const m of ms) {
    const x = w(m);
    W += x;
    H += x * m.home_goals;
    A += x * m.away_goals;
  }
  const avgH = H / W, avgA = A / W;

  const ids = new Set();
  const games = new Map();
  for (const m of ms) {
    ids.add(m.home_team_id);
    ids.add(m.away_team_id);
    games.set(m.home_team_id, (games.get(m.home_team_id) || 0) + 1);
    games.set(m.away_team_id, (games.get(m.away_team_id) || 0) + 1);
  }
  const att = new Map([...ids].map((i) => [i, 1]));
  const def = new Map([...ids].map((i) => [i, 1]));
  const add = (mp, k, v) => mp.set(k, (mp.get(k) || 0) + v);
  const normalise = (mp) => {
    const mean = [...mp.values()].reduce((a, b) => a + b, 0) / mp.size;
    for (const [k, v] of mp) mp.set(k, v / mean);
  };

  for (let it = 0; it < iters; it++) {
    const num = new Map(), den = new Map();
    for (const m of ms) {
      const x = w(m);
      add(num, m.home_team_id, x * m.home_goals);
      add(den, m.home_team_id, x * avgH * def.get(m.away_team_id));
      add(num, m.away_team_id, x * m.away_goals);
      add(den, m.away_team_id, x * avgA * def.get(m.home_team_id));
    }
    for (const i of ids) att.set(i, (num.get(i) + priorGoals) / (den.get(i) + priorGoals));
    normalise(att);

    const num2 = new Map(), den2 = new Map();
    for (const m of ms) {
      const x = w(m);
      add(num2, m.home_team_id, x * m.away_goals);
      add(den2, m.home_team_id, x * avgA * att.get(m.away_team_id));
      add(num2, m.away_team_id, x * m.home_goals);
      add(den2, m.away_team_id, x * avgH * att.get(m.home_team_id));
    }
    for (const i of ids) def.set(i, (num2.get(i) + priorGoals) / (den2.get(i) + priorGoals));
    normalise(def);
  }
  return { avgH, avgA, att, def, games, nMatches: ms.length };
}

export function expectedGoals(fit, homeId, awayId) {
  if (!fit || !fit.att.has(homeId) || !fit.att.has(awayId)) return null;
  return {
    lamH: fit.avgH * fit.att.get(homeId) * fit.def.get(awayId),
    lamA: fit.avgA * fit.att.get(awayId) * fit.def.get(homeId),
  };
}

/**
 * EXACT P(no team scores 3 in a row), assuming independent Poisson scoring.
 * With two independent Poisson processes the goal sequence is i.i.d. with
 * P(home) = lamH / (lamH + lamA), and the total N is Poisson(lamH + lamA).
 * A "3-in-a-row" is a run of 3 identical letters in that sequence.
 * No Monte Carlo noise, so equal inputs always give equal outputs.
 */
export function pNoRun3(lamH, lamA, maxGoals = 30) {
  const lam = lamH + lamA;
  if (!(lam > 0)) return 1;
  const p = lamH / lam, q = 1 - p;
  let pois = Math.exp(-lam); // P(N = 0)
  let total = pois; // zero goals: always NO
  // state after n goals: [H run 1, H run 2, A run 1, A run 2]
  let s = [p, 0, q, 0];
  pois *= lam; // P(N = 1)
  total += pois;
  for (let n = 2; n <= maxGoals; n++) {
    s = [p * (s[2] + s[3]), p * s[0], q * (s[0] + s[1]), q * s[2]]; // runs of 3 are dropped
    pois *= lam / n;
    total += pois * (s[0] + s[1] + s[2] + s[3]);
  }
  return total;
}

/** Recency-weighted H2H shrunk toward the league average. null if they never met in the data. */
export function headToHead(matches, homeId, awayId, asOf, { halfLifeDays = 1095, priorWeight = 2, leagueAvgTotal = null } = {}) {
  const ms = priorTo(matches, asOf).filter(
    (m) =>
      (m.home_team_id === homeId && m.away_team_id === awayId) ||
      (m.home_team_id === awayId && m.away_team_id === homeId)
  );
  if (ms.length === 0) return null;
  const now = ts(asOf);
  let W = 0, S = 0, hw = 0, d = 0, aw = 0;
  for (const m of ms) {
    const x = Math.pow(0.5, (now - ts(m.kickoff_at)) / DAY / halfLifeDays);
    W += x;
    S += x * (m.home_goals + m.away_goals);
    const hg = m.home_team_id === homeId ? m.home_goals : m.away_goals;
    const ag = m.home_team_id === homeId ? m.away_goals : m.home_goals;
    if (hg > ag) hw++; else if (hg === ag) d++; else aw++;
  }
  return {
    meetings: ms.length,
    homeWins: hw,
    draws: d,
    awayWins: aw,
    shrunkAvgTotalGoals: leagueAvgTotal != null ? (S + priorWeight * leagueAvgTotal) / (W + priorWeight) : S / W,
    text: `H2H (${ms.length} in data): ${hw}W-${d}D-${aw}L for the home side`,
  };
}

export function restDays(tm, asOf) {
  if (!tm.length) return null;
  return Math.round(((ts(asOf) - ts(tm[tm.length - 1].date)) / DAY) * 10) / 10;
}

/** Drivers come from this match's own numbers only. Each has a direction. */
export function buildDrivers(c) {
  const out = [];
  const f = (x) => x.toFixed(2);
  const pct = (x) => `${Math.round(x * 100)}%`;
  const tot = c.lamH + c.lamA;
  const hi = Math.max(c.lamH, c.lamA), lo = Math.min(c.lamH, c.lamA);

  if (tot < 2.3) out.push({ dir: "for", text: `Low expected goals (${f(tot)} total: ${f(c.lamH)} v ${f(c.lamA)}) leaves little room for long runs.` });
  else if (tot > 3.0) out.push({ dir: "against", text: `High expected goals (${f(tot)} total) makes a 3-goal run more likely.` });

  if (lo > 0 && hi / lo >= 2) out.push({ dir: "against", text: `Clear favourite (${f(hi)} v ${f(lo)} expected goals) raises one-sided runaway risk.` });

  const cs = (c.profH.cleanSheetRate + c.profA.cleanSheetRate) / 2;
  if (cs >= 0.35) out.push({ dir: "for", text: `Both sides keep many clean sheets (${pct(c.profH.cleanSheetRate)} and ${pct(c.profA.cleanSheetRate)}).` });

  const ps = (c.profH.provableStreakRate + c.profA.provableStreakRate) / 2;
  if (ps >= 0.15) out.push({ dir: "against", text: `${pct(ps)} of recent games had a 3+ goal haul to nil.` });

  const lowRest = [c.restHome, c.restAway].filter((r) => r != null && r < 4);
  if (lowRest.length) out.push({ dir: "against", text: `Short rest (${Math.min(...lowRest)} days) for at least one side.` });

  if (out.length === 0) out.push({ dir: "neutral", text: "No standout driver: probability is close to the league base rate." });
  return out.slice(0, 3);
}

/**
 * Everything the picker needs for one fixture, or { skip: true, reason }.
 * `matches` = finished matches from the same competition set (several seasons if possible).
 */
export function buildMatchContext(matches, fixture, { minGames = 8, formWindow = 5, shrink = 1 } = {}) {
  const asOf = fixture.kickoff_at;
  const prior = priorTo(matches, asOf);
  const base = leagueRates(prior);
  const fit = fitStrengths(prior, asOf);
  if (!fit) return { skip: true, reason: `only ${prior.length} finished matches in data, need 30+ to fit ratings` };

  const hId = fixture.home_team_id, aId = fixture.away_team_id;
  for (const [name, id] of [[fixture.home_team, hId], [fixture.away_team, aId]]) {
    const g = fit.games.get(id) || 0;
    if (g < minGames) return { skip: true, reason: `${name} has only ${g} finished matches in data, need ${minGames}` };
  }

  const tmH = teamMatches(prior, hId), tmA = teamMatches(prior, aId);
  const xg = expectedGoals(fit, hId, aId);
  const profH = teamProfile(tmH.slice(-10), { minGames });
  const profA = teamProfile(tmA.slice(-10), { minGames });
  if (!xg || !profH || !profA) return { skip: true, reason: "could not build team profiles" };

  // Shrink expected goals toward the league average: lamNew = base + w * (lam - base).
  // w = 1 is the raw model; w = 0 ignores the teams. The backtest supports about 0.5.
  const w = Math.min(1, Math.max(0, shrink));
  const lamH = base.avgHome + w * (xg.lamH - base.avgHome);
  const lamA = base.avgAway + w * (xg.lamA - base.avgAway);

  const restHome = restDays(tmH, asOf), restAway = restDays(tmA, asOf);
  const h2h = headToHead(prior, hId, aId, asOf, { leagueAvgTotal: base.avgTotal });
  return {
    skip: false,
    pNo: pNoRun3(lamH, lamA),
    lamH,
    lamA,
    shrink: w,
    formHome: formBars(tmH, formWindow),
    formAway: formBars(tmA, formWindow),
    profH,
    profA,
    h2hText: h2h ? h2h.text : "H2H: no previous meetings in data",
    h2h,
    restHome,
    restAway,
    league: base,
    drivers: buildDrivers({ lamH, lamA, profH, profA, restHome, restAway }),
    dataGames: Math.min(fit.games.get(hId), fit.games.get(aId)),
  };
}

export default {
  certainLabel, priorTo, teamMatches, formBars, teamProfile, leagueRates, fitStrengths,
  expectedGoals, pNoRun3, headToHead, restDays, buildDrivers, buildMatchContext,
};