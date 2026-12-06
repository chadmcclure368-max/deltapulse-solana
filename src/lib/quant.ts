/**
 * Pure quantitative finance & Paradigm Dynamic pm-AMM pricing library.
 * Zero chain dependencies — shared by UI, live arbitrage engine, and Node tests.
 */

export const SWAP_FEE_RATE = 0.02; // 2% protocol fee on USDC leg (50% DAO / 50% creator)
const SQRT_2 = Math.SQRT2;
const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);

/** Standard normal PDF phi(z) */
export function stdNormalPdf(z: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * z * z);
}

/** Abramowitz & Stegun 7.1.26 error function approximation (max error < 1.5e-7) */
export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-a * a);
  return sign * y;
}

/** Standard normal CDF Phi(z) */
export function stdNormalCdf(z: number): number {
  return 0.5 * (1 + erf(z / SQRT_2));
}

/** Acklam rational approximation for inverse normal CDF Phi^{-1}(p), p in (0, 1) */
export function stdNormalInvCdf(p: number): number {
  const clamped = Math.min(1 - 1e-9, Math.max(1e-9, p));
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  if (clamped < pLow) {
    const q = Math.sqrt(-2 * Math.log(clamped));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (clamped <= pHigh) {
    const q = clamped - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - clamped));
  return -(
    (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

/**
 * Black-Scholes Digital Binary Call/Put fair probability under perp funding drift.
 *   P(S_T > K) = Phi(d2), where d2 = [ln(S/K) + (mu - 0.5*sigma^2)*tau] / (sigma*sqrt(tau))
 *   annualizedFundingDrift = fundingRate8h * 3 * 365
 */
export interface DigitalOddsInput {
  spot: number;
  strike: number;
  direction: "above" | "below";
  timeToExpiryYears: number;
  annualVol: number; // e.g. 0.72 for 72% annualized crypto vol
  annualDrift?: number; // annualized perp funding rate drift (clamped to [-0.35, 0.35])
}

export interface DigitalOddsResult {
  fairProb: number;
  d2: number;
  binaryDeltaPerPctMove: number;
}

export function blackScholesDigitalOdds(input: DigitalOddsInput): DigitalOddsResult {
  const { spot, strike, direction, timeToExpiryYears, annualVol } = input;
  const tau = Math.max(timeToExpiryYears, 1 / (365 * 24 * 60)); // >= 1 minute
  const sigma = Math.max(0.05, Math.min(3.0, annualVol));
  const mu = Math.max(-0.35, Math.min(0.35, input.annualDrift ?? 0));
  const denom = sigma * Math.sqrt(tau);
  const d2 = (Math.log(Math.max(spot, 1e-9) / Math.max(strike, 1e-9)) + (mu - 0.5 * sigma * sigma) * tau) / denom;
  const probAbove = stdNormalCdf(d2);
  const fairProb = direction === "above" ? probAbove : 1 - probAbove;
  // Sensitivity of binary probability to a +1% spot move: dP/d(ln S) * 0.01
  const rawDelta = (stdNormalPdf(d2) / denom) * 0.01;
  const binaryDeltaPerPctMove = direction === "above" ? rawDelta : -rawDelta;
  return {
    fairProb: Math.min(0.995, Math.max(0.005, fairProb)),
    d2,
    binaryDeltaPerPctMove,
  };
}

/**
 * Compute fee-aware arbitrage edge & Fractional-Kelly trade recommendation
 * against a live Solana pm-AMM market (2% USDC-leg swap fee).
 */
export interface ArbSignal {
  action: "BUY_YES" | "BUY_NO" | "HOLD";
  grossEdgeBps: number;
  netEdgeBps: number;
  kellyFraction: number;
  suggestedUsdc: number;
  effectiveEntryPrice: number;
}

export function evaluatePerpBinaryEdge(
  fairProbYes: number,
  ammPriceYes: number,
  bankrollUsdc: number,
  feeRate = SWAP_FEE_RATE,
  kellyScale = 0.25,
  maxTradeUsdc = 50,
): ArbSignal {
  const pFair = Math.min(0.995, Math.max(0.005, fairProbYes));
  const pAmm = Math.min(0.995, Math.max(0.005, ammPriceYes));
  const diff = pFair - pAmm;
  const grossEdgeBps = Math.round(Math.abs(diff) * 10_000);

  if (diff > 0) {
    // Buying YES costs pAmm / (1 - feeRate) effective per winning $1 share
    const effPrice = Math.min(0.999, pAmm / (1 - feeRate));
    const netEdge = pFair - effPrice;
    const netEdgeBps = Math.round(netEdge * 10_000);
    if (netEdge <= 0.005) {
      return { action: "HOLD", grossEdgeBps, netEdgeBps, kellyFraction: 0, suggestedUsdc: 0, effectiveEntryPrice: effPrice };
    }
    // Kelly for binary contract paying 1/effPrice: f* = (pFair - effPrice) / (1 - effPrice)
    const fFull = Math.max(0, Math.min(1, netEdge / Math.max(1 - effPrice, 0.01)));
    const fScaled = fFull * kellyScale;
    const suggestedUsdc = Math.min(maxTradeUsdc, Math.max(1, Math.round(bankrollUsdc * fScaled * 10) / 10));
    return { action: "BUY_YES", grossEdgeBps, netEdgeBps, kellyFraction: fScaled, suggestedUsdc, effectiveEntryPrice: effPrice };
  }

  // Buying NO
  const pFairNo = 1 - pFair;
  const pAmmNo = 1 - pAmm;
  const effPrice = Math.min(0.999, pAmmNo / (1 - feeRate));
  const netEdge = pFairNo - effPrice;
  const netEdgeBps = Math.round(netEdge * 10_000);
  if (netEdge <= 0.005) {
    return { action: "HOLD", grossEdgeBps, netEdgeBps, kellyFraction: 0, suggestedUsdc: 0, effectiveEntryPrice: effPrice };
  }
  const fFull = Math.max(0, Math.min(1, netEdge / Math.max(1 - effPrice, 0.01)));
  const fScaled = fFull * kellyScale;
  const suggestedUsdc = Math.min(maxTradeUsdc, Math.max(1, Math.round(bankrollUsdc * fScaled * 10) / 10));
  return { action: "BUY_NO", grossEdgeBps, netEdgeBps, kellyFraction: fScaled, suggestedUsdc, effectiveEntryPrice: effPrice };
}

/**
 * Dynamic pm-AMM vs Uniswap v2 CPMM vs Hanson LMSR LVR rate comparison
 * under Gaussian score dynamics (Moallemi & Robinson, Paradigm Nov 2024).
 *
 * For an outcome token with price P = Phi(z) and instantaneous variance
 *   sigma_P^2(P, tau) = phi(Phi^{-1}(P))^2 / tau
 * The instantaneous LVR-to-Pool-Value rate is:
 *   beta(P) = 0.5 * (-V''(P) / V(P)) * sigma_P^2(P, tau)
 *
 * - Dynamic pm-AMM: V(P) = L_eff * phi(Phi^{-1}(P)), so -V''(P) = L_eff / phi(Phi^{-1}(P))
 *   => beta_pmAMM(P) = 1 / (2 * tau)  [STRICTLY CONSTANT across ALL prices P in (0, 1)!]
 * - CPMM (x*y=k): V(P) = 2*sqrt(k * P * (1-P)), -V''(P)/V(P) = 1 / (4 * P^2 * (1-P)^2)
 *   => beta_CPMM(P) explodes near P -> 0 and P -> 1, and bleeds unevenly near 50%!
 * - LMSR: V(P) = b * H_2(P) (binary entropy), -V''(P)/V(P) = 1 / (P*(1-P)*H_2(P))
 */
export interface AmmLvrPoint {
  price: number;
  pmAmmLvrRate: number; // % of pool value per day
  cpmmLvrRate: number;
  lmsrLvrRate: number;
  pmAmmPoolValueNorm: number; // V(P) / V(0.5)
}

export function computeAmmLvrComparison(remainingDays: number, steps = 39): AmmLvrPoint[] {
  const tauDays = Math.max(0.05, remainingDays);
  const points: AmmLvrPoint[] = [];
  const phi0 = stdNormalPdf(0);

  for (let i = 0; i < steps; i++) {
    const p = 0.04 + (0.92 * i) / (steps - 1);
    const z = stdNormalInvCdf(p);
    const phiZ = stdNormalPdf(z);
    const sigmaPSqPerDay = (phiZ * phiZ) / tauDays;

    // 1. Dynamic pm-AMM: -V''(P)/V(P) = 1 / phi(z)^2  =>  beta = 1 / (2 * tauDays)
    const pmAmmRate = (0.5 * (1 / (phiZ * phiZ)) * sigmaPSqPerDay) * 100;

    // 2. CPMM (Uniswap v2 binary pool): -V''(P)/V(P) = 1 / (4 * p^2 * (1-p)^2)
    const cpmmCurv = 1 / (4 * p * p * (1 - p) * (1 - p));
    const cpmmRate = Math.min(250, 0.5 * cpmmCurv * sigmaPSqPerDay * 100);

    // 3. LMSR: V(P) = -b * [p ln p + (1-p) ln(1-p)], -V''(P)/V(P) = 1 / (p*(1-p)*H(p))
    const entropy = -(p * Math.log(p) + (1 - p) * Math.log(1 - p));
    const lmsrCurv = 1 / (p * (1 - p) * Math.max(entropy, 1e-6));
    const lmsrRate = Math.min(250, 0.5 * lmsrCurv * sigmaPSqPerDay * 100);

    points.push({
      price: Number(p.toFixed(4)),
      pmAmmLvrRate: Number(pmAmmRate.toFixed(4)),
      cpmmLvrRate: Number(cpmmRate.toFixed(4)),
      lmsrLvrRate: Number(lmsrRate.toFixed(4)),
      pmAmmPoolValueNorm: Number((phiZ / phi0).toFixed(4)),
    });
  }
  return points;
}

/** Parse a perp-anchored market name like "SOL > $65 (7d)" or "BTC < $45000" into strike metadata */
export interface ParsedStrike {
  asset: "SOL" | "BTC" | "ETH" | "JUP";
  direction: "above" | "below";
  strike: number;
}

export function parsePerpStrikeFromName(name: string): ParsedStrike | null {
  const upper = name.toUpperCase();
  // Skip cross-asset ratio markets (e.g. "SOL/ETH ratio closes above 0.08")
  if (/\bRATIO\b|\b(SOL|BTC|ETH|JUP)\s*\/\s*(SOL|BTC|ETH|JUP)\b/.test(upper)) {
    return null;
  }
  const m = upper.match(/\b(SOL|BTC|ETH|JUP)\b[^<>]*?(>|>=|ABOVE|TOP|OVER|<|<=|BELOW|UNDER)\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)(K)?/);
  if (!m) return null;
  const asset = m[1] as ParsedStrike["asset"];
  const op = m[2];
  const rawNum = Number(m[3].replace(/,/g, ""));
  if (!Number.isFinite(rawNum) || rawNum <= 0) return null;
  const strike = m[4] === "K" ? rawNum * 1000 : rawNum;
  const direction: "above" | "below" =
    op.startsWith("<") || op === "BELOW" || op === "UNDER" ? "below" : "above";
  return { asset, direction, strike };
}

/** Decode fixed-size UTF-8 byte array `number[]` from Anchor MarketAccount.name */
export function decodeAccountName(raw: number[] | Uint8Array | string): string {
  if (typeof raw === "string") return raw.replace(/\0+$/g, "").trim();
  const bytes = Uint8Array.from(raw);
  const zeroIdx = bytes.indexOf(0);
  const sliced = zeroIdx >= 0 ? bytes.subarray(0, zeroIdx) : bytes;
  return new TextDecoder().decode(sliced).trim();
}
