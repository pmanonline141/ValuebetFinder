// services/football-market.js
// Uses the bookmaker's margin-free P(Under 2.5) to anchor the expected goal TOTAL.
// With independent Poisson scoring the total is Poisson(lamH + lamA), so
// P(Under 2.5) = P(total <= 2) = e^-L (1 + L + L^2/2), which can be inverted for L.
// The model's home/away split is kept; only the total moves toward the market.
//
// There are no historical odds in the free data, so this step cannot be backtested.
// It rests on the market's goal total being a better estimate than a two-season fit.

import { pNoRun3 } from "./football-history.js";

const pUnder25 = (lam) => Math.exp(-lam) * (1 + lam + (lam * lam) / 2);

/** Expected total goals implied by P(Under 2.5), or null if the probability is unusable. */
export function impliedTotalGoals(pUnder) {
  if (!(pUnder > 0.02 && pUnder < 0.98)) return null;
  let lo = 0.05, hi = 10; // pUnder25 is decreasing in lam
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (pUnder25(mid) > pUnder) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Moves the expected total toward the market-implied total.
 * weight = share given to the market (assumed 0.75; not estimated from data).
 */
export function anchorToMarket(lamH, lamA, pUnder, weight = 0.75) {
  const marketTotal = impliedTotalGoals(pUnder);
  if (marketTotal == null) return null;
  const modelTotal = lamH + lamA;
  const w = Math.min(1, Math.max(0, weight));
  const total = w * marketTotal + (1 - w) * modelTotal;
  const share = lamH / modelTotal;
  const h = total * share;
  const a = total * (1 - share);
  return { lamH: h, lamA: a, modelTotal, marketTotal, total, pNo: pNoRun3(h, a) };
}

export default { impliedTotalGoals, anchorToMarket };