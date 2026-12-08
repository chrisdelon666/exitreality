import { NextRequest, NextResponse } from "next/server";
import { cgGetTrendingPools, cgSearchPools, UpstreamError, type CgDiscoveredToken } from "@/lib/coingecko";
import { cacheGet, cacheSet } from "@/lib/cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface DiscoverPayload {
  mode: "trending" | "search";
  query: string | null;
  tokens: CgDiscoveredToken[];
  fetchedAt: string;
}

export async function GET(req: NextRequest) {
  const rawQ = (req.nextUrl.searchParams.get("q") || "").trim();
  const fetchedAt = new Date().toISOString();

  if (rawQ.length > 64) {
    return NextResponse.json(
      {
        error: "Search query too long (max 64 characters).",
        errorType: "validation",
        retryable: false,
        source: "CoinGecko Onchain API",
        fetchedAt,
      },
      { status: 400 }
    );
  }

  const mode = rawQ.length > 0 ? "search" : "trending";
  const cacheKey = mode === "search" ? `discover:q:${rawQ.toLowerCase()}` : "discover:trending";
  const cached = cacheGet<DiscoverPayload>(cacheKey);
  if (cached.hit) {
    return NextResponse.json({
      data: cached.data,
      source: "CoinGecko Onchain API",
      fetchedAt: cached.data.fetchedAt,
      cacheHit: true,
    });
  }

  try {
    const tokens =
      mode === "search" ? await cgSearchPools(rawQ, 8) : await cgGetTrendingPools(10);
    const payload: DiscoverPayload = {
      mode,
      query: mode === "search" ? rawQ : null,
      tokens,
      fetchedAt,
    };
    if (tokens.length > 0) {
      cacheSet(cacheKey, payload, { complete: true });
    }
    return NextResponse.json({
      data: payload,
      source: "CoinGecko Onchain API",
      fetchedAt,
      cacheHit: false,
    });
  } catch (e) {
    const status = e instanceof UpstreamError && e.status >= 400 && e.status < 600 ? e.status : 502;
    return NextResponse.json(
      {
        error: e instanceof Error ? e.message : "CoinGecko discovery lookup failed",
        errorType: status === 429 ? "rate_limit" : "upstream",
        retryable: status === 429 || status >= 500,
        source: "CoinGecko Onchain API",
        fetchedAt,
      },
      { status }
    );
  }
}
