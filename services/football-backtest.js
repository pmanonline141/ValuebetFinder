// services/football-backtest.js
// Walk-forward (expanding window) backtest using ONLY what final scores prove exactly.
//
// Goal order is not available on the free plan, so the full NO/YES target cannot
// be scored. But two events are exactly observable from the final score:
//   E_NO  = certainly NO  (both teams <= 2 goals)
//   E_YES = certainly YES (one side's goals can't be split into runs of <= 2)
// The model's Poisson goals imply a probability for each. Scoring those against
// reality, against a constant-rate baseline, tests the same goal-rate engine that
// produces P(NO). It also gives hard bounds: P(E_NO) <= P(NO) <= 1 - P(E_YES).
//
// Every prediction uses only matches strictly before that match's kickoff.

import { buildMatchContext, certainLabel } from "./football-history.js";

function pmf(lam, max) {
  const out = [Math.exp(-lam)];
  for (let k = 1; k <= max; k++) out.push((out[k - 1] * lam) / k);
  return out;
}

/** Model probabilities of the exactly-observable outcomes, from Poisson goals. */
export function pCertainOutcomes(lamH, lamA, max = 25) {
  const ph = pmf(lamH, max), pa = pmf(lamA, max);
  let no = 0, yes = 0, tot = 0;
  for (let h = 0; h <= max; h++) {
    for (let a = 0; a <= max; a++) {
      const p = ph[h] * pa[a];
      tot += p;
      const lab = certainLabel(h, a);
      if (lab === "NO") no += p;
      else if (lab === "YES") yes += p;
    }
  }
  return { pCertainNo: no / tot, pCertainYes: yes / tot, pAmbiguous: 1 - (no + yes) / tot };
}

const EPS = 1e-6;
const logLoss = (p, y) => -(y * Math.log(Math.min(1 - EPS, Math.max(EPS, p))) + (1 - y) * Math.log(Math.min(1 - EPS, Math.max(EPS, 1 - p))));
const brier = (p, y) => (p - y) ** 2;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Bootstrap CI of the mean of `diffs` (model loss minus baseline loss; negative = model better). */
function bootstrapCI(diffs, reps, seed) {
  const r = rng(seed);
  const n = diffs.length;
  const means = [];
  for (let b = 0; b < reps; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += diffs[Math.floor(r() * n)];
    means.push(s / n);
  }
  means.sort((a, b) => a - b);
  return { lo: means[Math.floor(0.025 * reps)], hi: means[Math.floor(0.975 * reps)] };
}

function bins(rows, key, outcome, k) {
  const sorted = [...rows].sort((a, b) => a[key] - b[key]);
  const out = [];
  for (let i = 0; i < k; i++) {
    const part = sorted.slice(Math.floor((i * sorted.length) / k), Math.floor(((i + 1) * sorted.length) / k));
    if (part.length) out.push({ n: part.length, predicted: mean(part.map((r) => r[key])), observed: mean(part.map((r) => r[outcome])) });
  }
  return out;
}

/**
 * Shrinkage curve. Each match's expected goals are pulled toward its league's
 * average: lam' = base + w * (lam - base). w = 0 ignores the teams; w = 1 is the full model.
 * Loss = log loss on certain-NO plus log loss on certain-YES, per match.
 * The best w is chosen on the same data, so treat the gain as optimistic.
 */
export function shrinkCurve(rows, { grid = [0, 0.25, 0.5, 0.75, 1], bootstrap = 500, seed = 1 } = {}) {
  const perW = grid.map((w) => ({
    w,
    losses: rows.map((r) => {
      const c = pCertainOutcomes(r.baseLamH + w * (r.lamH - r.baseLamH), r.baseLamA + w * (r.lamA - r.baseLamA));
      return logLoss(c.pCertainNo, r.yNo) + logLoss(c.pCertainYes, r.yYes);
    }),
  }));
  const zero = perW.find((x) => x.w === 0).losses;
  const out = perW.map((x) => {
    const diffs = x.losses.map((v, i) => v - zero[i]);
    return { w: x.w, loss: mean(x.losses), diffVsZero: mean(diffs), ci: x.w === 0 ? { lo: 0, hi: 0 } : bootstrapCI(diffs, bootstrap, seed + 100 + Math.round(x.w * 100)) };
  });
  const best = out.reduce((a, b) => (b.loss < a.loss ? b : a));
  const clear = out.filter((c) => c.w > 0 && c.ci.hi < 0); // weights whose whole CI is below w = 0
  const bestClear = clear.length ? clear.reduce((a, b) => (b.loss < a.loss ? b : a)) : null;
  return { curve: out, bestW: best.w, bestBeatsZero: best.w > 0 && best.ci.hi < 0, bestClearW: bestClear ? bestClear.w : null };
}

/** All statistics from a list of scored rows (one league, or several pooled). */
export function summarizeRows(rows, { skipped = 0, warmup = 0, bootstrap = 1000, seed = 1 } = {}) {
  if (rows.length === 0) return { n: 0, skipped, note: "no scorable matches" };

  const evaluate = (pKey, bKey, yKey, offset) => {
    const mLL = rows.map((r) => logLoss(r[pKey], r[yKey]));
    const bLL = rows.map((r) => logLoss(r[bKey], r[yKey]));
    const diffs = mLL.map((x, i) => x - bLL[i]);
    return {
      logLossModel: mean(mLL),
      logLossBaseline: mean(bLL),
      brierModel: mean(rows.map((r) => brier(r[pKey], r[yKey]))),
      brierBaseline: mean(rows.map((r) => brier(r[bKey], r[yKey]))),
      diffMean: mean(diffs),
      diffCI: bootstrapCI(diffs, bootstrap, seed + offset),
      calibration: bins(rows, pKey, yKey, 5),
    };
  };

  const sorted = [...rows].sort((a, b) => a.pNo - b.pNo);
  const third = Math.floor(sorted.length / 3);
  const tercile = (part) => ({
    n: part.length,
    meanModelPNo: mean(part.map((r) => r.pNo)),
    observedCertainNo: mean(part.map((r) => r.yNo)),
    observedCertainYes: mean(part.map((r) => r.yYes)),
    observedAmbiguous: mean(part.map((r) => r.yAmb)),
  });

  const obsNoLower = mean(rows.map((r) => r.yNo));
  const obsNoUpper = 1 - mean(rows.map((r) => r.yYes));
  const modelMeanPNo = mean(rows.map((r) => r.pNo));
  const eNo = evaluate("pCertainNo", "baseNo", "yNo", 11);
  const eYes = evaluate("pCertainYes", "baseYes", "yYes", 23);

  return {
    n: rows.length,
    skipped,
    warmup,
    observed: { certainNo: obsNoLower, certainYes: mean(rows.map((r) => r.yYes)), ambiguous: mean(rows.map((r) => r.yAmb)) },
    model: {
      meanPNo: modelMeanPNo,
      meanPCertainNo: mean(rows.map((r) => r.pCertainNo)),
      meanPCertainYes: mean(rows.map((r) => r.pCertainYes)),
    },
    noBounds: { lower: obsNoLower, upper: obsNoUpper, modelInsideBounds: modelMeanPNo >= obsNoLower && modelMeanPNo <= obsNoUpper },
    certainNo: eNo,
    certainYes: eYes,
    // Better than baseline only if the whole 95% interval of (model - baseline) log loss is below 0.
    beatsBaseline: { certainNo: eNo.diffCI.hi < 0, certainYes: eYes.diffCI.hi < 0 },
    terciles: { bottom: tercile(sorted.slice(0, third)), middle: tercile(sorted.slice(third, 2 * third)), top: tercile(sorted.slice(2 * third)) },
    shrinkage: shrinkCurve(rows, { bootstrap: Math.min(bootstrap, 500), seed }),
  };
}

/**
 * matches: finished matches { kickoff_at, home_team_id, away_team_id, home_goals, away_goals }
 * warmup: number of earliest matches used only as history, never scored.
 * Returns the summary plus `rows`, so several leagues can be pooled with summarizeRows.
 */
export function runBacktest(matches, { warmup = 150, minGames = 8, bootstrap = 1000, seed = 1 } = {}) {
  const ms = matches
    .filter((m) => Number.isInteger(m.home_goals) && Number.isInteger(m.away_goals))
    .sort((a, b) => new Date(a.kickoff_at) - new Date(b.kickoff_at));

  const rows = [];
  let skipped = 0;
  let priorNo = 0, priorYes = 0;
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    if (i >= warmup) {
      const fixture = {
        fixture_id: m.fixture_id, kickoff_at: m.kickoff_at,
        home_team_id: m.home_team_id, away_team_id: m.away_team_id,
        home_team: `team ${m.home_team_id}`, away_team: `team ${m.away_team_id}`,
      };
      const ctx = buildMatchContext(ms, fixture, { minGames, shrink: 1 }); // raw model; shrinkage is evaluated separately
      if (ctx.skip) {
        skipped++;
      } else {
        const lab = certainLabel(m.home_goals, m.away_goals);
        const pc = pCertainOutcomes(ctx.lamH, ctx.lamA);
        rows.push({
          pNo: ctx.pNo,
          lamH: ctx.lamH,
          lamA: ctx.lamA,
          baseLamH: ctx.league.avgHome,
          baseLamA: ctx.league.avgAway,
          pCertainNo: pc.pCertainNo,
          pCertainYes: pc.pCertainYes,
          // constant baselines use ONLY earlier matches (Laplace-smoothed)
          baseNo: (priorNo + 1) / (i + 2),
          baseYes: (priorYes + 1) / (i + 2),
          yNo: lab === "NO" ? 1 : 0,
          yYes: lab === "YES" ? 1 : 0,
          yAmb: lab === null ? 1 : 0,
        });
      }
    }
    const lab = certainLabel(m.home_goals, m.away_goals);
    if (lab === "NO") priorNo++;
    else if (lab === "YES") priorYes++;
  }
  return { ...summarizeRows(rows, { skipped, warmup, bootstrap, seed }), rows };
}

const p1 = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const f4 = (x) => x.toFixed(4);

/** Printable report for one league or a pooled set. */
export function formatReport(title, r) {
  if (!r.n) return `=== ${title} ===\nNo scorable matches.`;
  const L = [];
  L.push(`=== ${title} ===`);
  L.push(`Scored ${r.n} matches (${r.skipped} skipped for thin history)`);
  L.push(`Observed: certain NO ${p1(r.observed.certainNo)} | certain YES ${p1(r.observed.certainYes)} | order-dependent ${p1(r.observed.ambiguous)}`);
  L.push(`Model mean: certain NO ${p1(r.model.meanPCertainNo)} | certain YES ${p1(r.model.meanPCertainYes)}`);
  L.push(
    `True NO rate must lie in [${p1(r.noBounds.lower)}, ${p1(r.noBounds.upper)}]; model mean P(NO) = ${p1(r.model.meanPNo)} -> ` +
      (r.noBounds.modelInsideBounds ? "inside the bounds" : "OUTSIDE the bounds (model is miscalibrated)")
  );
  for (const [name, e, beats] of [["certain NO", r.certainNo, r.beatsBaseline.certainNo], ["certain YES", r.certainYes, r.beatsBaseline.certainYes]]) {
    L.push("", `-- ${name} --`);
    L.push(`log loss  model ${f4(e.logLossModel)} vs constant ${f4(e.logLossBaseline)} | diff ${f4(e.diffMean)} (95% CI ${f4(e.diffCI.lo)} to ${f4(e.diffCI.hi)})`);
    L.push(`Brier     model ${f4(e.brierModel)} vs constant ${f4(e.brierBaseline)}`);
    L.push(beats ? "=> model beats the constant baseline (whole CI below 0)" : "=> NOT shown to beat the constant baseline");
    L.push("calibration (predicted vs observed, by quintile):");
    for (const b of e.calibration) L.push(`   n=${String(b.n).padStart(4)}  predicted ${p1(b.predicted)}  observed ${p1(b.observed)}`);
  }
  L.push("", "-- Does a higher model P(NO) mean fewer streaks? (terciles by model P(NO)) --");
  for (const [k, t] of Object.entries(r.terciles)) {
    L.push(`${k.padEnd(7)} n=${t.n}  mean P(NO) ${p1(t.meanModelPNo)}  certain NO ${p1(t.observedCertainNo)}  certain YES ${p1(t.observedCertainYes)}`);
  }
  L.push("", "-- Shrinkage: how much of the model's team information is worth trusting? --");
  L.push("w = 0 ignores the teams (league average); w = 1 is the full model. Loss = log loss(certain NO) + log loss(certain YES).");
  for (const c of r.shrinkage.curve) {
    L.push(`w ${c.w.toFixed(2)}  loss ${f4(c.loss)}  vs w=0: ${c.w === 0 ? "-" : `${f4(c.diffVsZero)} (95% CI ${f4(c.ci.lo)} to ${f4(c.ci.hi)})`}`);
  }
  const sh = r.shrinkage;
  if (sh.bestClearW != null) {
    L.push(`=> Statistically clear gain over w = 0 at w = ${sh.bestClearW}` + (sh.bestW !== sh.bestClearW ? ` (lowest loss overall is at w = ${sh.bestW}, but its own interval includes 0)` : "") + ". Chosen in-sample, so optimistic.");
  } else if (sh.bestW === 0) {
    L.push("=> Best is w = 0: the team information adds nothing detectable over the league average.");
  } else {
    L.push(`=> Lowest loss at w = ${sh.bestW}, but no weight shows a statistically clear gain over w = 0.`);
  }
  L.push("", "A useful model: certain NO rises and certain YES falls from bottom to top.");
  return L.join("\n");
}

export default { runBacktest, summarizeRows, shrinkCurve, formatReport, pCertainOutcomes };