// services/football-compare.js
// Who predicts better: the model, the market, or a blend? Scored only on outcomes that the
// final score settles exactly:
//   Under 2.5   = total goals <= 2   (this is exactly what the market price is about)
//   certain NO  = both teams <= 2 goals
//   certain YES = a run of 3 is unavoidable (see certainLabel)
// Blend weight w is the share given to the market's goal total: w = 0 is the model alone,
// w = 1 is the market total with the model's home/away split.

import { certainLabel } from "./football-history.js";
import { anchorToMarket, impliedTotalGoals } from "./football-market.js";
import { pCertainOutcomes } from "./football-backtest.js";
import { latestPreKickoff } from "./football-log.js";

const pU25 = (l) => Math.exp(-l) * (1 + l + (l * l) / 2);
const EPS = 1e-6;
const logLoss = (p, y) => -(y * Math.log(Math.min(1 - EPS, Math.max(EPS, p))) + (1 - y) * Math.log(Math.min(1 - EPS, Math.max(EPS, 1 - p))));
const brier = (p, y) => (p - y) ** 2;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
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

/** Pairs each fixture's last pre-kickoff snapshot with its result. */
export function joinPairs(logRows, resultRows, minHours = 1) {
  const best = latestPreKickoff(logRows, minHours);
  const results = new Map(resultRows.map((r) => [r.fixture_id, r]));
  const pairs = [];
  for (const [id, rec] of best) {
    const res = results.get(id);
    if (res) pairs.push({ rec, res });
  }
  return pairs;
}

const EVENTS = [
  ["under25", "pU", "yU", "Under 2.5 (total goals <= 2)"],
  ["certainNo", "pNo", "yNo", "certain NO (both teams <= 2)"],
  ["certainYes", "pYes", "yYes", "certain YES (run of 3 unavoidable)"],
];

export function buildComparison(pairs, { bootstrap = 1000, seed = 1, weights = [0, 0.25, 0.5, 0.75, 1], minWithOdds = 100 } = {}) {
  const rows = [];
  for (const { rec, res } of pairs) {
    const lamH = rec.model_lam_home, lamA = rec.model_lam_away;
    if (!(lamH > 0 && lamA > 0)) continue;
    const total = res.home_goals + res.away_goals;
    const label = certainLabel(res.home_goals, res.away_goals);
    rows.push({ lamH, lamA, pMkt: rec.market_under25, total, yU: total <= 2 ? 1 : 0, yNo: label === "NO" ? 1 : 0, yYes: label === "YES" ? 1 : 0 });
  }
  const odds = rows.filter((r) => typeof r.pMkt === "number" && r.pMkt > 0.02 && r.pMkt < 0.98);

  const modelPred = rows.map((r) => {
    const c = pCertainOutcomes(r.lamH, r.lamA);
    return { pU: pU25(r.lamH + r.lamA), pNo: c.pCertainNo, pYes: c.pCertainYes };
  });
  const modelOnly = {
    n: rows.length,
    under25: { predicted: mean(modelPred.map((p) => p.pU)), observed: mean(rows.map((r) => r.yU)) },
    certainNo: { predicted: mean(modelPred.map((p) => p.pNo)), observed: mean(rows.map((r) => r.yNo)) },
    certainYes: { predicted: mean(modelPred.map((p) => p.pYes)), observed: mean(rows.map((r) => r.yYes)) },
  };

  const out = { nSettled: rows.length, nWithOdds: odds.length, minWithOdds, enough: odds.length >= minWithOdds, modelOnly, weights };
  if (odds.length === 0) return { ...out, events: null, totals: null, verdict: "No settled matches with market odds yet." };

  const pred = weights.map((w) =>
    odds.map((r) => {
      const a = anchorToMarket(r.lamH, r.lamA, r.pMkt, w);
      const c = pCertainOutcomes(a.lamH, a.lamA);
      return { pU: pU25(a.total), pNo: c.pCertainNo, pYes: c.pCertainYes };
    })
  );

  out.events = {};
  EVENTS.forEach(([key, pKey, yKey], ei) => {
    const losses = weights.map((_, wi) => odds.map((r, i) => logLoss(pred[wi][i][pKey], r[yKey])));
    const curve = weights.map((w, wi) => {
      const diffs = losses[wi].map((v, i) => v - losses[0][i]);
      return {
        w,
        loss: mean(losses[wi]),
        brier: mean(odds.map((r, i) => brier(pred[wi][i][pKey], r[yKey]))),
        diffVsModel: wi === 0 ? 0 : mean(diffs),
        ci: wi === 0 ? { lo: 0, hi: 0 } : bootstrapCI(diffs, bootstrap, seed + 31 * ei + wi),
      };
    });
    const best = curve.reduce((a, b) => (b.loss < a.loss ? b : a));
    const last = curve[curve.length - 1];
    out.events[key] = {
      observed: mean(odds.map((r) => r[yKey])),
      curve,
      bestW: best.w,
      marketClearlyBetter: last.ci.hi < 0, // full market weight beats the model alone, whole interval below 0
      modelClearlyBetter: last.ci.lo > 0, // full market weight is worse than the model alone
      clearBlendWs: curve.filter((c) => c.w > 0 && c.w < 1 && c.ci.hi < 0).map((c) => c.w), // partial blends that clearly beat the model alone
    };
  });

  const mTot = odds.map((r) => impliedTotalGoals(r.pMkt));
  const modelTot = odds.map((r) => r.lamH + r.lamA);
  const actual = odds.map((r) => r.total);
  out.totals = {
    actualMean: mean(actual),
    modelMean: mean(modelTot),
    marketMean: mean(mTot),
    modelMAE: mean(actual.map((a, i) => Math.abs(a - modelTot[i]))),
    marketMAE: mean(actual.map((a, i) => Math.abs(a - mTot[i]))),
  };

  const u = out.events.under25;
  if (!out.enough) out.verdict = `Not enough data yet: ${odds.length} settled matches with odds, need at least ${minWithOdds}. Numbers below are descriptive only.`;
  else if (u.modelClearlyBetter) out.verdict = "The model alone predicts Under 2.5 better than the market total (clear).";
  else if (u.marketClearlyBetter) out.verdict = `The market total predicts Under 2.5 better than the model alone (clear). Lowest loss at market weight ${u.bestW}.`;
  else if (u.clearBlendWs.length) out.verdict = `Mixing the market into the model beats the model alone (clear at weight ${u.clearBlendWs.join(", ")}). Lowest loss at market weight ${u.bestW}; the full market total is not clearly different from the blend.`;
  else out.verdict = `No clear difference between model and market on Under 2.5. Lowest loss at market weight ${u.bestW}, but not statistically separable from the model alone.`;
  return out;
}

const p1 = (x) => `${(x * 100).toFixed(1)}%`;
const f4 = (x) => x.toFixed(4);

export function formatComparison(r, { logRows = 0, bad = 0, pending = 0 } = {}) {
  const L = [];
  L.push("=== Model vs market (settled matches only) ===");
  L.push(`Log snapshots: ${logRows}${bad ? ` (${bad} unreadable lines)` : ""} | settled matches: ${r.nSettled} | with market odds: ${r.nWithOdds} | pending results: ${pending}`);
  L.push("", `VERDICT: ${r.verdict}`);
  if (r.nSettled > 0) {
    const m = r.modelOnly;
    L.push("", `Model alone on all ${m.n} settled matches (predicted vs observed):`);
    L.push(`  Under 2.5   ${p1(m.under25.predicted)} vs ${p1(m.under25.observed)}`);
    L.push(`  certain NO  ${p1(m.certainNo.predicted)} vs ${p1(m.certainNo.observed)}`);
    L.push(`  certain YES ${p1(m.certainYes.predicted)} vs ${p1(m.certainYes.observed)}`);
  }
  if (r.events) {
    const t = r.totals;
    L.push("", `Goal totals on matches with odds: actual ${t.actualMean.toFixed(2)} | model ${t.modelMean.toFixed(2)} | market ${t.marketMean.toFixed(2)}`);
    L.push(`  mean absolute error per match: model ${t.modelMAE.toFixed(2)} | market ${t.marketMAE.toFixed(2)}`);
    for (const [key, , , title] of EVENTS) {
      const e = r.events[key];
      L.push("", `-- ${title}: observed ${p1(e.observed)} --`);
      L.push("market weight  log loss   vs model alone (95% CI)");
      for (const c of e.curve) {
        L.push(`   ${c.w.toFixed(2)}        ${f4(c.loss)}   ${c.w === 0 ? "-" : `${f4(c.diffVsModel)} (${f4(c.ci.lo)} to ${f4(c.ci.hi)})`}`);
      }
    }
    L.push("", "Negative differences mean the blend beats the model alone. An interval that includes 0 is not a clear difference.");
  }
  return L.join("\n");
}

export default { joinPairs, buildComparison, formatComparison };
