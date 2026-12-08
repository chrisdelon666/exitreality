// Exit simulation: Jupiter v2 quote-only calls for a list of USD sizes,
// plus an exit ladder (max sell at <=1% / <=2% / <=5% / <=10% estimated
// execution shortfall) built from a bounded set of live probe quotes, with
// one verification quote per bracketed threshold. A clearly-labelled
// single-pool x*y=k model estimate is shown as a contrast to the routed quote.
//
// NOTHING HERE EXECUTES A TRADE: every Jupiter call is GET /order without a
// taker (quote-only, transaction: null). Quotes are point-in-time; re-quote
// before any real trade.
import { getAnalyze, type AnalyzeData } from "./analyze";
import { jupQuote } from "./jupiter";
import {
  usdToAtomic,
  atomicToTokens,
  executionShortfallPct,
  feeUsd,
  netProceeds,
  effectivePrice,
  poolOnlyEstimate,
  ladderBracket,
  resolveDecimals,
} from "./math";

export interface ExitRow {
  sizeUsd: number;
  inAmountAtomic: string;
  tokensSold: number;
  /** USDC the quote returns — totalOutputAmount when present, else outAmount.
   *  Used as-is; the fee is already inside the quote, never subtracted again. */
  outUsd: number;
  feeBps: number;
  /** INFORMATIONAL APPROXIMATION ONLY (feeUsd = size * feeBps / 10000).
   *  The fee is already included in the quote and deducted automatically,
   *  so this is never subtracted from outUsd. netProceeds = outUsd. */
  feeUsd: number;
  /** Estimated execution shortfall: (sizeUsd - outUsd) / sizeUsd * 100.
   *  Positive = cost; negative = the quote beat the spot reference price. */
  executionShortfallPct: number;
  jupiterPriceImpactPct: number | null;
  router: string | null;
  effectivePriceUsd: number;
  poolOnly: { outUsd: number; impactPct: number } | null;
  /** Jupiter's portion of the fee (platformFee.feeBps), or null if absent. */
  platformFeeBps: number | null;
  /** Mint the platform fee is charged in, or null if absent. */
  feeMint: string | null;
  /** Which output field outUsd came from. */
  outAmountField: "totalOutputAmount" | "outAmount";
  /** CoinGecko spot price used to size this trade (reference price). */
  referencePriceUsd: number;
}

export type LadderKind = "verified" | "observed" | "capped" | "below-minimum" | "none";

export interface LadderEntry {
  thresholdPct: number;
  /** Max sell size at this threshold, or null for below-minimum / none. For
   *  "capped" this is the largest probed size — a lower bound ("at least"),
   *  not a true maximum. */
  sizeUsd: number | null;
  kind: LadderKind;
  /** Human-readable basis for the kind/size (e.g. capped = "at least"). */
  basis: string;
  /** Largest size actually probed with a live quote. */
  maxTestedUsd: number;
  /** Number of live probe quotes the ladder was built from. */
  probesUsed: number;
  /** Size of the verification quote, when the estimate was verified live. */
  verifiedAtUsd: number | null;
}

export interface ExitData {
  mint: string;
  symbol: string;
  priceUsd: number;
  decimals: number;
  rows: ExitRow[];
  /** Requested sizes that Jupiter could not route (e.g. $50k on a thin $15k-LP token). */
  unquotableSizes: { sizeUsd: number; reason: string }[];
  ladder: LadderEntry[];
  /** Live probe points the ladder was built from (grid probes only). */
  probes: { sizeUsd: number; executionShortfallPct: number }[];
  /** Largest size actually probed with a live quote. */
  maxTestedUsd: number;
  topPoolReserveUsd: number | null;
  source: string;
  fetchedAt: string;
  note: string;
}

const LADDER_THRESHOLDS = [1, 2, 5, 10];
const LADDER_GRID = [250, 1000, 5000, 25000, 100000];
const LADDER_STOP_SHORTFALL_PCT = 10;
const LADDER_EXTRA_SIZE = 200000;

export async function getExit(
  mint: string,
  sizes: number[],
  opts?: { ladder?: boolean }
): Promise<ExitData> {
  const withLadder = opts?.ladder !== false;
  const analysis: AnalyzeData = await getAnalyze(mint);

  // Decimals conflict: refuse to size trades rather than silently pick one.
  if (analysis.decimalsConflict) {
    const cg = analysis.decimalsSources.coingecko;
    const rpc = analysis.decimalsSources.solanaRpc;
    throw new Error(
      `Token decimals conflict for ${mint}: CoinGecko reports ${cg} decimals but Solana RPC reports ${rpc} decimals — refusing to size trades`
    );
  }
  // Defensive: same check on the raw sources even if the flag ever lags.
  const resolved = resolveDecimals(
    analysis.decimalsSources.coingecko,
    analysis.decimalsSources.solanaRpc,
    analysis.decimalsSources.known
  );
  if (resolved.conflict) {
    throw new Error(
      `Token decimals conflict for ${mint}: CoinGecko reports ${analysis.decimalsSources.coingecko} decimals but Solana RPC reports ${analysis.decimalsSources.solanaRpc} decimals — refusing to size trades`
    );
  }

  const price = analysis.token.priceUsd!;
  const decimals = analysis.decimals;
  if (decimals == null)
    throw new Error("Could not determine token decimals from CoinGecko or Solana RPC");
  const reserve = analysis.topPool?.reserveUsd ?? null;

  // Probe grid: requested sizes merged with the ladder grid, sorted ascending.
  // Jupiter keyless is 0.5 RPS, so calls run sequentially with a 700ms gap.
  const grid = withLadder
    ? [...new Set([...sizes, ...LADDER_GRID])].sort((a, b) => a - b)
    : [...new Set(sizes)].sort((a, b) => a - b);

  const quotes = new Map<number, ExitRow>();
  const quoteOne = async (size: number): Promise<ExitRow> => {
    const atomic = usdToAtomic(size, price, decimals);
    const q = await jupQuote(mint, atomic, 50);
    const tokensSold = atomicToTokens(atomic, decimals);
    const shortfall = executionShortfallPct(q.outUsd, size);
    const row: ExitRow = {
      sizeUsd: size,
      inAmountAtomic: atomic.toString(),
      tokensSold,
      outUsd: q.outUsd,
      feeBps: q.feeBps,
      // Informational only — the fee is already in the quote; netProceeds = outUsd.
      feeUsd: feeUsd(size, q.feeBps),
      executionShortfallPct: shortfall,
      jupiterPriceImpactPct: q.priceImpactPct,
      router: q.router,
      effectivePriceUsd: effectivePrice(q.outUsd, tokensSold),
      poolOnly: reserve != null ? poolOnlyEstimate(size, reserve) : null,
      platformFeeBps: q.platformFeeBps,
      feeMint: q.feeMint,
      outAmountField: q.outAmountField,
      referencePriceUsd: price,
    };
    // Touch netProceeds so the identity (net proceeds = outUsd, fee never
    // subtracted again) is enforced in code, not just in a comment.
    if (netProceeds(row.outUsd) !== row.outUsd) throw new Error("netProceeds invariant broken");
    return row;
  };

  // Probe ascending with per-size fault isolation: on thin long-tail pools,
  // $250/$1k/$10k may quote cleanly while $50k exceeds liquidity and returns
  // no-route. Disclose unquotable sizes instead of failing the entire token.
  let stopped = false;
  let lastErr: unknown = null;
  const unquotableSizes: { sizeUsd: number; reason: string }[] = [];
  for (const size of grid) {
    if (stopped && !sizes.includes(size)) continue;
    try {
      const row = await quoteOne(size);
      quotes.set(size, row);
      if (row.executionShortfallPct > LADDER_STOP_SHORTFALL_PCT) stopped = true;
    } catch (err) {
      lastErr = err;
      stopped = true;
      if (sizes.includes(size)) {
        const msg = err instanceof Error ? err.message : "No Jupiter route for this size";
        unquotableSizes.push({ sizeUsd: size, reason: msg });
      }
    }
  }
  if (quotes.size === 0) {
    throw lastErr instanceof Error ? lastErr : new Error("No Jupiter route available for this token");
  }

  // Conditional extra probe: $200k only if the $100k probe still satisfies
  // the 10% threshold (and was actually probed, i.e. we did not stop early).
  const hundredK = quotes.get(100000);
  if (
    withLadder &&
    hundredK != null &&
    hundredK.executionShortfallPct <= LADDER_STOP_SHORTFALL_PCT &&
    !stopped
  ) {
    try {
      const row = await quoteOne(LADDER_EXTRA_SIZE);
      quotes.set(LADDER_EXTRA_SIZE, row);
    } catch {
      /* $200k extra probe unavailable — keep $100k as largest tested size */
    }
  }

  const rows = sizes.map((s) => quotes.get(s)!).filter(Boolean);
  const probes = [...quotes.values()]
    .sort((a, b) => a.sizeUsd - b.sizeUsd)
    .map((r) => ({ sizeUsd: r.sizeUsd, executionShortfallPct: r.executionShortfallPct }));
  const maxTestedUsd = probes.length > 0 ? probes[probes.length - 1].sizeUsd : 0;

  let ladder: LadderEntry[] = [];
  if (!withLadder) {
    ladder = LADDER_THRESHOLDS.map((t) => ({
      thresholdPct: t,
      sizeUsd: null,
      kind: "none" as LadderKind,
      basis: "Ladder disabled for this call (opts.ladder = false).",
      maxTestedUsd,
      probesUsed: probes.length,
      verifiedAtUsd: null,
    }));
  } else {
    for (const threshold of LADDER_THRESHOLDS) {
      const bracket = ladderBracket(
        probes.map((p) => ({ sizeUsd: p.sizeUsd, shortfallPct: p.executionShortfallPct })),
        threshold
      );
      if (bracket.capped) {
        const largest = bracket.lower!;
        ladder.push({
          thresholdPct: threshold,
          sizeUsd: largest.sizeUsd,
          kind: "capped",
          basis: `At least $${largest.sizeUsd.toLocaleString("en-US")} — max tested size still satisfies the threshold, not a true maximum.`,
          maxTestedUsd,
          probesUsed: probes.length,
          verifiedAtUsd: null,
        });
        continue;
      }
      if (bracket.lower == null || bracket.estimateUsd == null) {
        const smallest = probes[0];
        ladder.push({
          thresholdPct: threshold,
          sizeUsd: null,
          kind: "below-minimum",
          basis:
            smallest != null
              ? `Smallest probe ($${smallest.sizeUsd.toLocaleString("en-US")}, shortfall ${smallest.executionShortfallPct.toFixed(2)}%) already exceeds the ${threshold}% threshold.`
              : "No probe quotes available.",
          maxTestedUsd,
          probesUsed: probes.length,
          verifiedAtUsd: null,
        });
        continue;
      }
      // Bracketed: one verification quote at the rounded estimate.
      const estimate = Math.min(200000, Math.max(100, Math.round(bracket.estimateUsd / 10) * 10));
      const lower = bracket.lower;
      let verifiedShortfall: number | null = null;
      const alreadyProbed = quotes.get(estimate);
      if (alreadyProbed != null) {
        verifiedShortfall = alreadyProbed.executionShortfallPct;
      } else {
        try {
          const vRow = await quoteOne(estimate);
          verifiedShortfall = vRow.executionShortfallPct;
        } catch {
          verifiedShortfall = null;
        }
      }
      if (verifiedShortfall != null && verifiedShortfall <= threshold) {
        ladder.push({
          thresholdPct: threshold,
          sizeUsd: estimate,
          kind: "verified",
          basis: `Verified with a live quote at $${estimate.toLocaleString("en-US")} (shortfall ${verifiedShortfall.toFixed(2)}% <= ${threshold}%).`,
          maxTestedUsd,
          probesUsed: probes.length,
          verifiedAtUsd: estimate,
        });
      } else {
        ladder.push({
          thresholdPct: threshold,
          sizeUsd: lower.sizeUsd,
          kind: "observed",
          basis: `Interpolated estimate $${estimate.toLocaleString("en-US")} did not verify (live shortfall ${verifiedShortfall != null ? verifiedShortfall.toFixed(2) : "n/a"}% > ${threshold}%); reporting the largest probe that satisfies the threshold ($${lower.sizeUsd.toLocaleString("en-US")}).`,
          maxTestedUsd,
          probesUsed: probes.length,
          verifiedAtUsd: null,
        });
      }
    }
  }

  return {
    mint,
    symbol: analysis.symbol,
    priceUsd: price,
    decimals,
    rows,
    unquotableSizes,
    ladder,
    probes,
    maxTestedUsd,
    topPoolReserveUsd: reserve,
    source: "Jupiter Swap API v2 (quote-only, no taker) + CoinGecko Onchain API",
    fetchedAt: new Date().toISOString(),
    note: "Estimated execution shortfall = (USD sold − USDC received) / USD sold, computed from the Jupiter v2 quote itself against the CoinGecko spot reference price at fetch time. Positive = cost; negative = the quote beat the spot reference price. These are quotes only (no taker, transaction: null) — nothing was executed. The platform fee is already included in the quote and deducted automatically, so the fee shown is informational only and is never subtracted from the amount received; net proceeds = USDC received (totalOutputAmount when present, else outAmount). The pool-only column is a single-pool x*y=k model estimate for contrast, not a quote.",
  };
}
