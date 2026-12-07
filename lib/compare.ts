// P1 cross-token comparison: per-token spot snapshot + Jupiter exit rows at
// fixed USD sizes, cheapest token per size, and insights computed from the
// live numbers only (never hardcoded).
import { getAnalyze } from "./analyze";
import { getExit } from "./exit";
import { executionShortfallPct } from "./math";

export interface CompareRow {
  sizeUsd: number;
  tokensSold: number;
  outUsd: number;
  feeBps: number;
  /** (inUsd - outUsd) / inUsd * 100. Positive = cost, negative = improvement. */
  executionShortfallPct: number;
  jupiterPriceImpactPct: number | null;
  router: string | null;
  effectivePriceUsd: number;
  referencePriceUsd: number;
  poolOnly: { outUsd: number; impactPct: number } | null;
}

export interface CompareToken {
  mint: string;
  symbol: string;
  name: string;
  priceUsd: number;
  decimals: number;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  topPoolReserveUsd: number | null;
  lockedLiquidityPct: number | null;
  rows: CompareRow[];
  cheapestAt: { sizeUsd: number; isCheapest: boolean }[];
}

export interface CompareData {
  mints: string[];
  sizes: number[];
  tokens: CompareToken[];
  failed: { mint: string; error: string }[];
  cheapestBySize: { sizeUsd: number; mint: string; symbol: string; executionShortfallPct: number; outUsd: number }[];
  insights: string[];
  source: string;
  fetchedAt: string;
  /** False when any requested mint failed; partial results are not cached as healthy. */
  complete: boolean;
}

function fmtUsd(n: number): string {
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}
function fmtPct(n: number, dp = 2): string {
  return n.toFixed(dp) + "%";
}

/**
 * Normalise a row from getExit to the contract CompareRow shape.
 * getExit rows already carry `executionShortfallPct` (contract); fall back
 * to the contract function computed from outUsd/sizeUsd if ever absent.
 */
export function normalizeExitRow(row: any, referencePriceUsd: number): CompareRow {
  const sizeUsd = Number(row.sizeUsd);
  const outUsd = Number(row.outUsd);
  const shortfall =
    typeof row.executionShortfallPct === "number"
      ? row.executionShortfallPct
      : executionShortfallPct(outUsd, sizeUsd);
  return {
    sizeUsd,
    tokensSold: Number(row.tokensSold ?? 0),
    outUsd,
    feeBps: Number(row.feeBps ?? 0),
    executionShortfallPct: shortfall,
    jupiterPriceImpactPct: row.jupiterPriceImpactPct ?? null,
    router: row.router ?? null,
    effectivePriceUsd: Number(row.effectivePriceUsd ?? 0),
    referencePriceUsd,
    poolOnly: row.poolOnly ?? null,
  };
}

export async function getCompare(mints: string[], sizes: number[] = [1000, 10000, 50000]): Promise<CompareData> {
  const fetchedAt = new Date().toISOString();
  const uniqueMints = [...new Set(mints)].slice(0, 5);
  const sortedSizes = [...new Set(sizes)].sort((a, b) => a - b);

  const tokens: CompareToken[] = [];
  const failed: { mint: string; error: string }[] = [];

  for (const mint of uniqueMints) {
    try {
      const analysis = await getAnalyze(mint);
      if (analysis.token.priceUsd == null || analysis.token.priceUsd <= 0)
        throw new Error("CoinGecko returned no usable price for this token");
      // Ladder probing is skipped: compare uses only the fixed-size exact
      // observations (contract: getExit(mint, sizes, { ladder: false })).
      const exit = await getExit(mint, sortedSizes, { ladder: false });
      const price = analysis.token.priceUsd;
      const rows = exit.rows.map((r: any) => normalizeExitRow(r, price));
      tokens.push({
        mint,
        symbol: analysis.symbol,
        name: analysis.name,
        priceUsd: price,
        decimals: analysis.decimals ?? 0,
        fdvUsd: analysis.token.fdvUsd ?? null,
        volume24hUsd: analysis.token.volume24hUsd ?? null,
        topPoolReserveUsd: analysis.topPool?.reserveUsd ?? null,
        lockedLiquidityPct: analysis.topPool?.lockedLiquidityPct ?? null,
        rows,
        cheapestAt: sortedSizes.map((s) => ({ sizeUsd: s, isCheapest: false })),
      });
    } catch (e) {
      failed.push({ mint, error: e instanceof Error ? e.message : String(e) });
    }
  }

  // Cheapest token per size (lowest execution shortfall).
  const cheapestBySize: CompareData["cheapestBySize"] = [];
  for (const size of sortedSizes) {
    let best: { token: CompareToken; row: CompareRow } | null = null;
    for (const t of tokens) {
      const row = t.rows.find((r) => r.sizeUsd === size);
      if (!row) continue;
      if (!best || row.executionShortfallPct < best.row.executionShortfallPct) best = { token: t, row };
    }
    if (best) {
      cheapestBySize.push({
        sizeUsd: size,
        mint: best.token.mint,
        symbol: best.token.symbol,
        executionShortfallPct: best.row.executionShortfallPct,
        outUsd: best.row.outUsd,
      });
      const tok = tokens.find((t) => t.mint === best!.token.mint)!;
      const entry = tok.cheapestAt.find((c) => c.sizeUsd === size);
      if (entry) entry.isCheapest = true;
    }
  }

  // Insights, computed from the live numbers only.
  const insights: string[] = [];
  if (tokens.length >= 2) {
    for (const size of sortedSizes) {
      const ranked = tokens
        .map((t) => ({ t, row: t.rows.find((r) => r.sizeUsd === size)! }))
        .filter((x) => x.row)
        .sort((a, b) => a.row.executionShortfallPct - b.row.executionShortfallPct);
      if (ranked.length >= 2) {
        const cheapest = ranked[0];
        const dearest = ranked[ranked.length - 1];
        if (cheapest.t.mint !== dearest.t.mint) {
          insights.push(
            `${cheapest.t.symbol} is cheapest to exit at ${fmtUsd(size)} (${fmtPct(cheapest.row.executionShortfallPct)} shortfall) while ${dearest.t.symbol} is most expensive (${fmtPct(dearest.row.executionShortfallPct)} shortfall).`
          );
        }
      }
    }
    // Reserve comparison: smallest-reserve token vs largest-reserve token.
    const withReserve = tokens.filter((t) => t.topPoolReserveUsd != null && t.topPoolReserveUsd > 0);
    if (withReserve.length >= 2) {
      const sorted = [...withReserve].sort((a, b) => (a.topPoolReserveUsd ?? 0) - (b.topPoolReserveUsd ?? 0));
      const small = sorted[0];
      const big = sorted[sorted.length - 1];
      const ratio = (big.topPoolReserveUsd ?? 0) / (small.topPoolReserveUsd ?? 1);
      const largestSize = sortedSizes[sortedSizes.length - 1];
      const smallRow = small.rows.find((r) => r.sizeUsd === largestSize);
      const bigRow = big.rows.find((r) => r.sizeUsd === largestSize);
      let implication = "reserve size alone does not determine the routed quote";
      if (smallRow && bigRow) {
        implication =
          smallRow.executionShortfallPct > bigRow.executionShortfallPct
            ? `and its ${fmtPct(smallRow.executionShortfallPct)} shortfall at ${fmtUsd(largestSize)} is larger than ${big.symbol}'s ${fmtPct(bigRow.executionShortfallPct)}`
            : `but its ${fmtPct(smallRow.executionShortfallPct)} shortfall at ${fmtUsd(largestSize)} is not larger than ${big.symbol}'s ${fmtPct(bigRow.executionShortfallPct)}; routing and pool shape matter`;
      }
      insights.push(
        `${small.symbol}'s top-pool reserve (${fmtUsd(small.topPoolReserveUsd ?? 0)}) is ${ratio.toFixed(1)}x smaller than ${big.symbol}'s (${fmtUsd(big.topPoolReserveUsd ?? 0)}), ${implication}.`
      );
    }
    // Volume / FDV comparison.
    const withVol = tokens.filter((t) => t.volume24hUsd != null && t.volume24hUsd > 0);
    if (withVol.length >= 2) {
      const sorted = [...withVol].sort((a, b) => (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0));
      insights.push(
        `${sorted[0].symbol} has the highest 24h volume (${fmtUsd(sorted[0].volume24hUsd ?? 0)}) versus ${sorted[sorted.length - 1].symbol} at ${fmtUsd(sorted[sorted.length - 1].volume24hUsd ?? 0)}.`
      );
    }
    const withFdv = tokens.filter((t) => t.fdvUsd != null && t.fdvUsd > 0);
    if (withFdv.length >= 2) {
      const sorted = [...withFdv].sort((a, b) => (b.fdvUsd ?? 0) - (a.fdvUsd ?? 0));
      insights.push(
        `${sorted[0].symbol} has the largest fully diluted valuation (${fmtUsd(sorted[0].fdvUsd ?? 0)}) versus ${sorted[sorted.length - 1].symbol} at ${fmtUsd(sorted[sorted.length - 1].fdvUsd ?? 0)}.`
      );
    }
  }
  if (failed.length > 0) {
    insights.push(
      `${failed.length} mint(s) could not be compared (${failed.map((f) => f.mint.slice(0, 6)).join(", ")}); no rows were fabricated for them.`
    );
  }
  if (insights.length === 0 && tokens.length > 0) {
    insights.push("Only one token returned data, so no cross-token comparison could be computed.");
  }

  return {
    mints: uniqueMints,
    sizes: sortedSizes,
    tokens,
    failed,
    cheapestBySize,
    insights,
    source: "CoinGecko Onchain API + Jupiter Swap API v2 (quote-only, no taker)",
    fetchedAt,
    complete: failed.length === 0 && tokens.length === uniqueMints.length,
  };
}
