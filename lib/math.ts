// Pure math for ExitReality. No I/O, no network — fully unit-testable.
// All money is USD unless stated otherwise; amounts are in token atomic units
// where the name says so.
//
// Terminology (P0): the honest cost of an exit is the *estimated execution
// shortfall* — how much less USDC you receive than the USD size you tried to
// sell, measured against the CoinGecko spot reference price:
//   executionShortfallPct = (inUsd - outUsd) / inUsd * 100
// POSITIVE = cost (you received less than the reference size); NEGATIVE =
// price improvement (the routed quote beat the spot reference price, which
// happens when the spot is stale/lagging). Never the reverse sign.

/** Convert a USD size to token atomic units: amount = usd / price * 10^decimals. */
export function usdToAtomic(usd: number, priceUsd: number, decimals: number): bigint {
  if (!isFinite(usd) || usd <= 0) throw new Error("usd must be > 0");
  if (!isFinite(priceUsd) || priceUsd <= 0) throw new Error("priceUsd must be > 0");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18)
    throw new Error("decimals out of range");
  const atomic = Math.floor((usd / priceUsd) * 10 ** decimals);
  if (atomic <= 0) throw new Error("amount too small for this price/decimals");
  return BigInt(atomic);
}

/** Convert token atomic units back to whole tokens. */
export function atomicToTokens(atomic: bigint, decimals: number): number {
  return Number(atomic) / 10 ** decimals;
}

/** USDC atomic (6 decimals) to USD. */
export function usdcAtomicToUsd(atomic: number | bigint): number {
  return Number(atomic) / 1e6;
}

/**
 * Estimated execution shortfall of an exit: (inUsd - outUsd) / inUsd * 100.
 * POSITIVE = cost/shortfall (received less than the reference size);
 * NEGATIVE = price improvement (the quote beat the spot reference price).
 * `inUsd` is the USD size at the CoinGecko spot reference price; `outUsd` is
 * the USDC the Jupiter quote returns (totalOutputAmount when present, else
 * outAmount) — used as-is, never reduced by the fee again, because the
 * platform fee is already included in the quote.
 */
export function executionShortfallPct(outUsd: number, inUsd: number): number {
  if (inUsd <= 0) throw new Error("inUsd must be > 0");
  return ((inUsd - outUsd) / inUsd) * 100;
}

/**
 * Jupiter platform fee in USD, from feeBps. INFORMATIONAL APPROXIMATION
 * ONLY: the fee is already included in the quote and deducted automatically
 * (per the Jupiter docs), so this must NEVER be subtracted from outUsd.
 * netProceeds = outUsd, full stop.
 */
export function feeUsd(inUsd: number, feeBps: number): number {
  return (inUsd * feeBps) / 10000;
}

/** Net proceeds = what the quote actually returns (outUsd). The fee is
 *  already inside the quote — it is NOT subtracted again. Kept as a named
 *  function so the formula is explicit and tested. */
export function netProceeds(outUsd: number): number {
  return outUsd;
}

/** Effective execution price: USD received per whole token sold. */
export function effectivePrice(outUsd: number, tokensSold: number): number {
  if (tokensSold <= 0) throw new Error("tokensSold must be > 0");
  return outUsd / tokensSold;
}

/**
 * Single-pool constant-product (x*y=k) model estimate for selling `sizeUsd`
 * of a token into ONE pool whose total reserve is `reserveUsd` (assumed
 * 50/50 by value, the standard Raydium/Orca-style pool shape).
 * Derived from the closed form: price impact = trade / quote-reserve, and
 * quote-reserve = reserveUsd / 2, so impact = 2 * sizeUsd / reserveUsd.
 * Returns { outUsd, impactPct } or null when the trade is >= half the pool
 * (the model breaks down — the pool cannot absorb it).
 * THIS IS A MODEL ESTIMATE, not a routed quote. It is shown only as a
 * contrast to the Jupiter routed quote.
 */
export function poolOnlyEstimate(
  sizeUsd: number,
  reserveUsd: number
): { outUsd: number; impactPct: number } | null {
  if (reserveUsd <= 0 || sizeUsd <= 0) return null;
  if (sizeUsd >= reserveUsd / 2) return null;
  const impactPct = (2 * sizeUsd) / reserveUsd; // fraction, not %
  return { outUsd: sizeUsd * (1 - impactPct), impactPct: impactPct * 100 };
}

export interface ShortfallProbe {
  sizeUsd: number;
  /** Estimated execution shortfall in % (positive = cost). */
  shortfallPct: number;
}

export interface LadderBracket {
  lower: { sizeUsd: number; shortfallPct: number } | null;
  upper: { sizeUsd: number; shortfallPct: number } | null;
  /** Log-space interpolated size, or null when the probes do not bracket. */
  estimateUsd: number | null;
  /** True when the largest probe still satisfies the threshold: there is no
   *  upper bracket, so the largest probe is a lower bound ("at least"), not
   *  a true maximum. */
  capped: boolean;
}

/**
 * Bracket a shortfall threshold between live probe points, interpolating in
 * log(size) space (linear in shortfall). Returns the bracketing probes and
 * the interpolated size, or estimateUsd null when there is no bracket:
 * - smallest probe already over the threshold → lower null (below-minimum);
 * - largest probe still under/equal → capped true (lower = largest probe);
 * - fewer than 2 probes, or an empty list → no bracket, estimate null.
 * A single probe can still report capped / below-minimum, but never an
 * estimate: one point cannot interpolate.
 */
export function ladderBracket(
  probes: { sizeUsd: number; shortfallPct: number }[],
  thresholdPct: number
): LadderBracket {
  const sorted = [...probes].sort((a, b) => a.sizeUsd - b.sizeUsd);
  if (sorted.length === 0) return { lower: null, upper: null, estimateUsd: null, capped: false };
  // Smallest probe already too costly: no lower bracket.
  if (sorted[0].shortfallPct > thresholdPct)
    return { lower: null, upper: sorted[0], estimateUsd: null, capped: false };
  // Largest probe still satisfies the threshold: no upper bracket.
  if (sorted[sorted.length - 1].shortfallPct <= thresholdPct)
    return { lower: sorted[sorted.length - 1], upper: null, estimateUsd: null, capped: true };
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (a.shortfallPct <= thresholdPct && b.shortfallPct > thresholdPct) {
      // Log-linear interpolation in size, linear in shortfall.
      const t = (thresholdPct - a.shortfallPct) / (b.shortfallPct - a.shortfallPct);
      const logSize =
        Math.log(a.sizeUsd) + t * (Math.log(b.sizeUsd) - Math.log(a.sizeUsd));
      return { lower: a, upper: b, estimateUsd: Math.exp(logSize), capped: false };
    }
  }
  return { lower: null, upper: null, estimateUsd: null, capped: false };
}

export interface DecimalsResolution {
  /** Resolved decimals (CoinGecko first, then Solana RPC, then known), or null. */
  decimals: number | null;
  /** true/false when CoinGecko and RPC both report decimals, else null. */
  match: boolean | null;
  /** True only when CoinGecko and RPC both report decimals and they differ.
   *  A conflict must never be silently resolved — the caller must refuse
   *  to size trades (getExit throws) or warn (getAnalyze flags it). */
  conflict: boolean;
}

/**
 * Resolve token decimals from CoinGecko (`cg`), Solana RPC (`rpc`) and the
 * known-token table (`known`). Precedence is cg → rpc → known. `conflict`
 * is true when cg and rpc are both present and differ.
 */
export function resolveDecimals(
  cg: number | null | undefined,
  rpc: number | null | undefined,
  known: number | null | undefined
): DecimalsResolution {
  const cgD = cg ?? null;
  const rpcD = rpc ?? null;
  const knownD = known ?? null;
  const conflict = cgD != null && rpcD != null && cgD !== rpcD;
  const match = cgD != null && rpcD != null ? cgD === rpcD : null;
  return { decimals: cgD ?? rpcD ?? knownD ?? null, match, conflict };
}

/**
 * True when `fetchedAtIso` is older than `ttlMs` (default 60_000 ms).
 * An unparseable timestamp is treated as stale — never trust it as fresh.
 */
export function isStale(fetchedAtIso: string, ttlMs = 60000): boolean {
  const t = Date.parse(fetchedAtIso);
  if (!Number.isFinite(t)) return true;
  return Date.now() - t > ttlMs;
}

/** Format helpers (display only). */
export function fmtUsd(n: number, dp = 2): string {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

/** Price display that preserves meaningful significant digits for long-tail tokens. */
export function fmtPrice(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n === 0) return "$0.00";
  if (Math.abs(n) >= 1) {
    return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  // maximumSignificantDigits avoids turning 0.000001939... into 0.000002.
  return "$" + n.toLocaleString("en-US", { maximumSignificantDigits: 6, useGrouping: false });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  });
}

/** Shared shortfall semantics across dashboard/report/embed: + = cost, - = improvement, 0 = neutral. */
export type ShortfallTone = "severe" | "cost" | "improvement" | "neutral";

export function shortfallTone(p: number | null | undefined): ShortfallTone {
  if (p == null || !Number.isFinite(p) || p === 0) return "neutral";
  if (p >= 2) return "severe";
  if (p > 0) return "cost";
  return "improvement";
}

export function shortfallLabel(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return "—";
  if (p === 0) return "at reference price";
  return p > 0 ? "cost" : "price improvement";
}

export function fmtPct(n: number, dp = 2): string {
  return n.toFixed(dp) + "%";
}

/** USD display that does not round a small non-zero stablecoin balance to $0.00. */
export function fmtUsdAdaptive(n: number | null | undefined, dp = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs > 0 && abs < 0.01) {
    return "$" + n.toLocaleString("en-US", { maximumSignificantDigits: 4, useGrouping: false });
  }
  return fmtUsd(n, dp);
}
export function truncMint(mint: string): string {
  return mint.length <= 12 ? mint : mint.slice(0, 6) + "…" + mint.slice(-4);
}
