// Shared server-side analysis: CoinGecko token + pools + top-pool detail,
// recent trades, 24h OHLCV, Solana RPC decimals cross-check, holders probe.
// All numbers are live; anything unavailable is reported as null, never faked.
import {
  cgGetToken,
  cgGetTokenPools,
  cgGetPool,
  cgGetPoolTrades,
  cgGetPoolOhlcv,
  coingeckoPlanInfo,
  type CgToken,
  type CgPool,
  type CgTrade,
  type CgOhlcvPoint,
  UpstreamError,
} from "./coingecko";
import { rpcGetMintInfo, rpcGetTokenSupply, type MintAuthorities } from "./solana";
import { knownToken } from "./tokens";
import { resolveDecimals } from "./math";
import {
  computeMarketRegime,
  computePoolFragility,
  type MarketRegimeSummary,
  type PoolFragilitySummary,
} from "./fragility";

export interface AnalyzeData {
  mint: string;
  symbol: string;
  name: string;
  token: CgToken;
  decimals: number | null;
  decimalsSources: { coingecko: number | null; solanaRpc: number | null; known: number | null };
  decimalsMatch: boolean | null;
  /** True when CoinGecko and Solana RPC both report decimals and they differ.
   *  /api/analyze still returns the data with this flag set (the UI warns);
   *  only getExit refuses to proceed and throws. */
  decimalsConflict: boolean;
  pools: CgPool[];
  topPool: (CgPool & { trades: CgTrade[]; ohlcv24h: CgOhlcvPoint[]; ohlcv7d: CgOhlcvPoint[] }) | null;
  /** Multi-pool liquidity dispersion, venue HHI, and unlocked top-pool pull stress. */
  fragility: PoolFragilitySummary;
  /** 7-day (168h) CoinGecko OHLCV volatility, drawdown, and regime metrics. */
  regime: MarketRegimeSummary;
  /** On-chain SPL / Token-2022 mint & freeze authorities from Solana RPC getAccountInfo. */
  authorities: MintAuthorities | null;
  /** On-chain UI total supply from Solana RPC getAccountInfo / getTokenSupply. */
  totalSupplyUi?: number | null;
  /** Capability of the configured plan, not proof that this token has holder data. */
  holdersAvailable: boolean;
  holdersPlan: "demo" | "pro";
  /** False when a pool/detail call failed transiently; incomplete analyses are not cached. */
  complete: boolean;
  source: string;
  fetchedAt: string;
}

export async function getAnalyzeUncached(mint: string): Promise<AnalyzeData> {
  const fetchedAt = new Date().toISOString();
  let token: CgToken;
  try {
    token = await cgGetToken(mint);
  } catch (e) {
    if (e instanceof UpstreamError) throw e;
    throw new UpstreamError("coingecko", 502, `CoinGecko request failed: ${String(e)}`);
  }
  if (token.priceUsd == null || token.priceUsd <= 0)
    throw new UpstreamError("coingecko", 502, "CoinGecko returned no usable price for this token");

  let pools: CgPool[] = [];
  let complete = true;
  try {
    pools = await cgGetTokenPools(mint);
  } catch {
    complete = false;
  }
  const top = pools[0] ?? null;
  // The Demo token endpoint omits price_change_percentage; the top pool's
  // h24 field is the same onchain source and is a valid fallback. Do not
  // invent a value when neither endpoint provides one.
  const tokenWithChange: CgToken = {
    ...token,
    priceChange24hPct: token.priceChange24hPct ?? top?.priceChange24hPct ?? null,
  };

  // Top-pool detail + trades + 168h (7d) OHLCV in parallel (same 1 CoinGecko call as 24h).
  let topPool: AnalyzeData["topPool"] = null;
  if (top) {
    const [detail, trades, ohlcv168] = await Promise.all([
      cgGetPool(top.address).catch(() => null),
      cgGetPoolTrades(top.address, 10).catch(() => [] as CgTrade[]),
      cgGetPoolOhlcv(top.address, 168).catch(() => [] as CgOhlcvPoint[]),
    ]);
    if (detail == null) complete = false;
    const merged: CgPool = { ...top, ...(detail ?? {}) };
    const sortedAsc = [...ohlcv168].sort((a, b) => a.t - b.t);
    const ohlcv24h = sortedAsc.slice(-24);
    topPool = { ...merged, trades, ohlcv24h, ohlcv7d: sortedAsc };
  }

  const poolsWithDetail = topPool && pools.length > 0 ? [topPool, ...pools.slice(1)] : pools;
  const fragility = computePoolFragility(poolsWithDetail, topPool?.lockedLiquidityPct ?? null);
  const regime = computeMarketRegime(topPool?.ohlcv7d ?? []);

  // Single RPC call getAccountInfo(jsonParsed) returns decimals + authorities;
  // fall back to getTokenSupply only if getAccountInfo omits decimals.
  const mintInfo = await rpcGetMintInfo(mint).catch(() => null);
  const supplyFallback =
    mintInfo?.decimals == null || mintInfo?.uiAmount == null
      ? await rpcGetTokenSupply(mint).catch(() => null)
      : null;
  const rpcDecimals = mintInfo?.decimals ?? supplyFallback?.decimals ?? null;
  const totalSupplyUi = mintInfo?.uiAmount ?? supplyFallback?.uiAmount ?? null;
  const authorities = mintInfo?.authorities ?? null;
  const plan = coingeckoPlanInfo();
  const known = knownToken(mint);
  const resolved = resolveDecimals(token.decimals, rpcDecimals, known?.decimals ?? null);
  const decimals = resolved.decimals;
  const decimalsMatch = resolved.match;

  return {
    mint,
    symbol: token.symbol ?? known?.symbol ?? "???",
    name: token.name ?? known?.name ?? "Unknown token",
    token: tokenWithChange,
    decimals,
    decimalsSources: {
      coingecko: token.decimals,
      solanaRpc: rpcDecimals,
      known: known?.decimals ?? null,
    },
    decimalsMatch,
    decimalsConflict: resolved.conflict,
    pools,
    topPool,
    fragility,
    regime,
    authorities,
    totalSupplyUi,
    holdersAvailable: plan.holdersAvailable,
    holdersPlan: plan.plan,
    complete,
    source: "CoinGecko Onchain API + Solana RPC (public)",
    fetchedAt,
  };
}

// A dashboard load calls getAnalyze from /api/analyze, /api/exit, and
// /api/concentration concurrently. Cache the completed analysis for the same
// 60s TTL as the route cache and deduplicate in-flight calls so a cold load
// does not fetch the same CoinGecko token/pool set three times. Errors are
// never cached. This is process-local, like the existing route cache.
const ANALYZE_TTL_MS = 60_000;
const ANALYZE_CACHE_MAX = 100;
const analyzeCache = new Map<string, { at: number; data: AnalyzeData }>();
const analyzeInflight = new Map<string, Promise<AnalyzeData>>();

export async function getAnalyze(mint: string): Promise<AnalyzeData> {
  const hit = analyzeCache.get(mint);
  if (hit && Date.now() - hit.at < ANALYZE_TTL_MS) return hit.data;

  const pending = analyzeInflight.get(mint);
  if (pending) return pending;

  const request = getAnalyzeUncached(mint)
    .then((data) => {
      if (!data.complete) return data;
      if (analyzeCache.size >= ANALYZE_CACHE_MAX) {
        const oldest = [...analyzeCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) analyzeCache.delete(oldest[0]);
      }
      analyzeCache.set(mint, { at: Date.now(), data });
      return data;
    })
    .finally(() => analyzeInflight.delete(mint));

  analyzeInflight.set(mint, request);
  return request;
}
