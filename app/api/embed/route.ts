import { NextResponse } from "next/server";
import { getExit } from "@/lib/exit";
import { getAnalyze } from "@/lib/analyze";
import { computeExitIntelligence } from "@/lib/fragility";
import { cacheGet, cacheSet } from "@/lib/cache";
import { isValidMint, DEFAULT_MINT } from "@/lib/tokens";

export const dynamic = "force-dynamic";

// Compact JSON for the embeddable analytics card.
export async function GET(req: Request) {
  const fetchedAt = new Date().toISOString();
  const mint = new URL(req.url).searchParams.get("mint") || DEFAULT_MINT;
  if (!isValidMint(mint)) {
    return NextResponse.json(
      { error: "Invalid Solana mint address", source: "exitreality", fetchedAt },
      { status: 400 }
    );
  }
  const key = `embed:${mint}`;
  const cached = cacheGet<any>(key);
  if (cached.hit) {
    return NextResponse.json({ data: cached.data, source: cached.data.source, fetchedAt, cacheHit: true });
  }
  try {
    const [analysis, exit] = await Promise.all([
      getAnalyze(mint),
      getExit(mint, [1000, 10000, 50000]),
    ]);
    const intel = computeExitIntelligence(
      analysis.token.fdvUsd,
      exit.ladder,
      exit.rows,
      analysis.topPool?.reserveUsd ?? null
    );
    const data = {
      mint,
      symbol: analysis.symbol,
      name: analysis.name,
      priceUsd: analysis.token.priceUsd,
      priceChange24hPct: analysis.token.priceChange24hPct,
      fdvUsd: analysis.token.fdvUsd,
      volume24hUsd: analysis.token.volume24hUsd,
      topPool: analysis.topPool
        ? {
            name: analysis.topPool.name,
            reserveUsd: analysis.topPool.reserveUsd,
            lockedLiquidityPct: analysis.topPool.lockedLiquidityPct,
            poolCreatedAt: analysis.topPool.poolCreatedAt,
          }
        : null,
      fragility: analysis.fragility,
      authorities: analysis.authorities,
      intel,
      exit: exit.rows.map((r) => ({
        sizeUsd: r.sizeUsd,
        outUsd: r.outUsd,
        executionShortfallPct: r.executionShortfallPct,
        router: r.router,
      })),
      unquotableSizes: exit.unquotableSizes ?? [],
      ladder: exit.ladder,
      source: "CoinGecko Onchain API + Jupiter Swap API v2 (quote-only) + Solana RPC",
      fetchedAt: exit.fetchedAt,
      complete: analysis.complete,
    };
    cacheSet(key, data, { complete: data.complete });
    return NextResponse.json({ data, source: data.source, fetchedAt: data.fetchedAt, cacheHit: false });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Embed data failed", source: "exitreality", fetchedAt },
      { status: 502 }
    );
  }
}
