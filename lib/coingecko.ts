// CoinGecko Onchain API — SERVER ONLY. Supports Demo and Pro keys via
// COINGECKO_API_PLAN/COINGECKO_API_BASE. The key is read from
// process.env.COINGECKO_API_KEY inside Route Handlers and is never sent to
// the client, never logged, never put in a response body.
import { isValidMint, rawPoolAddress } from "./tokens";

const CG_PLAN = (process.env.COINGECKO_API_PLAN || "pro").toLowerCase();
const CG_BASE =
  process.env.COINGECKO_API_BASE ||
  (CG_PLAN === "demo" ? "https://api.coingecko.com/api/v3" : "https://pro-api.coingecko.com/api/v3");
const CG_KEY_HEADER = CG_PLAN === "demo" ? "x-cg-demo-api-key" : "x-cg-pro-api-key";

export class UpstreamError extends Error {
  status: number;
  source: string;
  constructor(source: string, status: number, message: string) {
    super(message);
    this.source = source;
    this.status = status;
  }
}

function cgKey(): string {
  const k = process.env.COINGECKO_API_KEY;
  if (!k) throw new UpstreamError("coingecko", 500, "CoinGecko API is not configured on the server");
  return k;
}

export function coingeckoPlanInfo(): {
  plan: "demo" | "pro";
  batchLimit: number;
  holdersAvailable: boolean;
} {
  return {
    plan: CG_PLAN === "demo" ? "demo" : "pro",
    batchLimit: CG_PLAN === "demo" ? 30 : 50,
    // top_holders is an Analyst+ endpoint (documented max 40 for Solana).
    holdersAvailable: CG_PLAN !== "demo",
  };
}

async function cgFetch(path: string): Promise<{ status: number; json: any }> {
  let res: Response;
  try {
    res = await fetch(`${CG_BASE}${path}`, {
      headers: { [CG_KEY_HEADER]: cgKey(), accept: "application/json" },
      // Next.js fetch cache disabled: we run our own 60s cache in the routes.
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      throw new UpstreamError("coingecko", 504, "CoinGecko request timed out");
    }
    throw new UpstreamError("coingecko", 503, `CoinGecko network error: ${e instanceof Error ? e.message : String(e)}`);
  }
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

export interface CgToken {
  name: string | null;
  symbol: string | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  totalSupply: string | null;
  decimals: number | null;
  volume24hUsd: number | null;
  priceChange24hPct: number | null;
}

export interface CgPool {
  id: string;
  address: string;
  name: string;
  dex: string | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  priceChange24hPct: number | null;
  poolCreatedAt: string | null;
  lockedLiquidityPct: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  txns24h: { buys: number; sells: number; buyers: number; sellers: number } | null;
}

export interface CgTrade {
  kind: "buy" | "sell" | string;
  blockTimestamp: string | null;
  txHash: string | null;
  fromAddress: string | null;
  volumeUsd: number | null;
  priceUsd: number | null;
}

export interface CgOhlcvPoint {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** NOTE: the /info variant returns price_usd null — use the plain token
 *  endpoint (verified live 2026-12-07). */
export async function cgGetToken(mint: string): Promise<CgToken> {
  const { status, json } = await cgFetch(`/onchain/networks/solana/tokens/${mint}`);
  if (status !== 200 || !json?.data?.attributes)
    throw new UpstreamError("coingecko", status, `token lookup failed (HTTP ${status})`);
  const a = json.data.attributes;
  return {
    name: a.name ?? null,
    symbol: a.symbol ?? null,
    priceUsd: num(a.price_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    totalSupply: a.total_supply != null ? String(a.total_supply) : null,
    decimals: a.decimals != null ? Number(a.decimals) : null,
    volume24hUsd: num(a.volume_usd?.h24),
    priceChange24hPct: num(a.price_change_percentage?.h24),
  };
}

export interface CgBatchToken {
  mint: string;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  priceUsd: number | null;
}

/**
 * Batch token metadata + price. Official endpoint:
 * GET /onchain/networks/{network}/tokens/multi/{addresses}
 * (`tokens/data` in the docs). Supports 30 addresses on Demo and 50 on
 * Analyst/Pro; addresses not found are omitted by the API. Chunking keeps
 * each request within the documented plan limit and surfaces the exact
 * upstream HTTP status on failure — callers must not turn a 429/5xx into a
 * permanent "unpriced" result.
 */
export async function cgGetTokensMulti(mints: string[]): Promise<CgBatchToken[]> {
  const unique = [...new Set(mints)];
  if (unique.length === 0) return [];
  const limit = coingeckoPlanInfo().batchLimit;
  const out: CgBatchToken[] = [];
  for (let i = 0; i < unique.length; i += limit) {
    const chunk = unique.slice(i, i + limit);
    const { status, json } = await cgFetch(
      `/onchain/networks/solana/tokens/multi/${chunk.join(",")}`
    );
    if (status !== 200 || !Array.isArray(json?.data))
      throw new UpstreamError("coingecko", status, `batch token lookup failed (HTTP ${status})`);
    for (const row of json.data) {
      const a = row?.attributes;
      if (!a?.address) continue;
      out.push({
        mint: String(a.address),
        symbol: a.symbol != null ? String(a.symbol) : null,
        name: a.name != null ? String(a.name) : null,
        decimals: a.decimals != null ? Number(a.decimals) : null,
        priceUsd: num(a.price_usd),
      });
    }
  }
  return out;
}

export async function cgGetTokenPools(mint: string): Promise<CgPool[]> {
  const { status, json } = await cgFetch(`/onchain/networks/solana/tokens/${mint}/pools?page=1`);
  if (status !== 200 || !Array.isArray(json?.data))
    throw new UpstreamError("coingecko", status, `pool lookup failed (HTTP ${status})`);
  return json.data.map((p: any) =>
    poolFromAttributes(p.id, p.attributes || {}, p.relationships)
  );
}

/**
 * CoinGecko JSON:API puts the DEX in `relationships.dex.data.id`, not in
 * attributes. Keep an attributes fallback for older response shapes.
 */
export function dexFromRelationships(relationships: any): string | null {
  const id = relationships?.dex?.data?.id;
  if (id == null || String(id) === "") return null;
  return String(id).replace(/^solana_/, "");
}

function poolFromAttributes(id: string, a: any, relationships?: any): CgPool {
  return {
    id,
    address: rawPoolAddress(id),
    name: a.name ?? "",
    dex: dexFromRelationships(relationships) ?? a.dex_id ?? null,
    reserveUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    priceChange24hPct: num(a.price_change_percentage?.h24),
    poolCreatedAt: a.pool_created_at ?? null,
    lockedLiquidityPct: num(a.locked_liquidity_percentage),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    txns24h: a.transactions?.h24
      ? {
          buys: Number(a.transactions.h24.buys || 0),
          sells: Number(a.transactions.h24.sells || 0),
          buyers: Number(a.transactions.h24.buyers || 0),
          sellers: Number(a.transactions.h24.sellers || 0),
        }
      : null,
  };
}

export async function cgGetPool(address: string): Promise<CgPool | null> {
  const { status, json } = await cgFetch(`/onchain/networks/solana/pools/${address}`);
  if (status !== 200 || !json?.data?.attributes) return null;
  return poolFromAttributes(json.data.id, json.data.attributes, json.data.relationships);
}

export async function cgGetPoolTrades(address: string, limit = 10): Promise<CgTrade[]> {
  const { status, json } = await cgFetch(`/onchain/networks/solana/pools/${address}/trades`);
  if (status !== 200 || !Array.isArray(json?.data)) return [];
  return json.data.slice(0, limit).map((t: any) => {
    const a = t.attributes || {};
    return {
      kind: a.kind ?? "?",
      blockTimestamp: a.block_timestamp ?? null,
      txHash: a.tx_hash ?? null,
      fromAddress: a.tx_from_address ?? null,
      volumeUsd: num(a.volume_in_usd),
      priceUsd: num(a.price_from_in_usd ?? a.price_to_in_usd),
    };
  });
}

export async function cgGetPoolOhlcv(address: string, limit = 24): Promise<CgOhlcvPoint[]> {
  const { status, json } = await cgFetch(
    `/onchain/networks/solana/pools/${address}/ohlcv/hour?aggregate=1&limit=${limit}`
  );
  const list = json?.data?.attributes?.ohlcv_list;
  if (status !== 200 || !Array.isArray(list)) return [];
  return list.map((row: any[]) => ({
    t: row[0], o: row[1], h: row[2], l: row[3], c: row[4], v: row[5],
  }));
}

export interface CgTopHolder {
  rank: number;
  address: string;
  label: string | null;
  amount: string | null;
  percentage: number | null;
  valueUsd: number | null;
}

export interface CgTopHoldersResult {
  available: boolean;
  holders: CgTopHolder[];
  lastUpdatedAt: string | null;
  reason: string | null;
}

/**
 * Official holder endpoint: GET /onchain/networks/{network}/tokens/{address}/top_holders
 * (Analyst+; max 40 holders for Solana). On a Demo key we do not probe an
 * unsupported endpoint — we return an explicit, non-fabricated reason.
 */
export async function cgGetTopHolders(mint: string, limit = 40): Promise<CgTopHoldersResult> {
  const plan = coingeckoPlanInfo();
  if (!plan.holdersAvailable) {
    return {
      available: false,
      holders: [],
      lastUpdatedAt: null,
      reason:
        "CoinGecko top_holders requires Analyst plan or above; the configured credential is Demo",
    };
  }
  const holders = Math.max(1, Math.min(40, Math.floor(limit)));
  const qs = new URLSearchParams({ holders: String(holders) });
  const { status, json } = await cgFetch(
    `/onchain/networks/solana/tokens/${mint}/top_holders?${qs.toString()}`
  );
  if (status === 429 || status >= 500) {
    throw new UpstreamError("coingecko", status, `holder lookup failed (HTTP ${status})`);
  }
  if (status === 401 || status === 403) {
    return {
      available: false,
      holders: [],
      lastUpdatedAt: null,
      reason: `CoinGecko top_holders is not available for the configured credential (HTTP ${status})`,
    };
  }
  if (status === 404) {
    return {
      available: false,
      holders: [],
      lastUpdatedAt: null,
      reason: "CoinGecko top_holders returned 404 for this token",
    };
  }
  const list = json?.data?.attributes?.holders;
  if (status !== 200 || !Array.isArray(list)) {
    return {
      available: false,
      holders: [],
      lastUpdatedAt: null,
      reason: `CoinGecko top_holders returned an unexpected response (HTTP ${status})`,
    };
  }
  return {
    available: true,
    lastUpdatedAt: json?.data?.attributes?.last_updated_at ?? null,
    holders: list.slice(0, holders).map((h: any) => ({
      rank: Number(h.rank ?? 0),
      address: String(h.address ?? ""),
      label: h.label != null ? String(h.label) : null,
      amount: h.amount != null ? String(h.amount) : null,
      percentage: num(h.percentage),
      valueUsd: num(h.value),
    })),
    reason: null,
  };
}

export interface CgDiscoveredToken {
  mint: string;
  symbol: string;
  name: string;
  poolName: string;
  dex: string | null;
  priceUsd: number | null;
  reserveUsd: number | null;
  fdvUsd: number | null;
  volume24hUsd: number | null;
  priceChange24hPct: number | null;
}

const EXCLUDED_DISCOVER_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC (payout quote asset)
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "So11111111111111111111111111111111111111112", // WSOL
]);

function extractDiscoveredTokens(json: any, limit: number): CgDiscoveredToken[] {
  const pools = Array.isArray(json?.data) ? json.data : [];
  const included = new Map<string, any>();
  if (Array.isArray(json?.included)) {
    for (const item of json.included) {
      if (item?.id) included.set(String(item.id), item);
    }
  }
  const byMint = new Map<string, CgDiscoveredToken>();
  for (const p of pools) {
    const a = p?.attributes ?? {};
    const btId = p?.relationships?.base_token?.data?.id;
    const bt = btId ? included.get(String(btId))?.attributes : null;
    const mint = bt?.address
      ? String(bt.address)
      : typeof btId === "string" && btId.startsWith("solana_")
      ? btId.slice("solana_".length)
      : "";
    if (!mint || EXCLUDED_DISCOVER_MINTS.has(mint) || !isValidMint(mint)) continue;
    const reserveUsd = num(a.reserve_in_usd);
    const existing = byMint.get(mint);
    if (existing && (existing.reserveUsd ?? 0) >= (reserveUsd ?? 0)) continue;
    const poolName = String(a.name ?? "");
    const fallbackSym = poolName.split("/")[0]?.trim() || "???";
    byMint.set(mint, {
      mint,
      symbol: bt?.symbol ? String(bt.symbol) : fallbackSym,
      name: bt?.name ? String(bt.name) : fallbackSym,
      poolName,
      dex: dexFromRelationships(p?.relationships) ?? a.dex_id ?? null,
      priceUsd: num(a.base_token_price_usd),
      reserveUsd,
      fdvUsd: num(a.fdv_usd),
      volume24hUsd: num(a.volume_usd?.h24),
      priceChange24hPct: num(a.price_change_percentage?.h24),
    });
  }
  return [...byMint.values()].slice(0, limit);
}

/**
 * Live trending Solana long-tail pools from CoinGecko Onchain API (Demo + Pro).
 * GET /onchain/networks/solana/trending_pools?include=base_token,dex&page=1
 */
export async function cgGetTrendingPools(limit = 10): Promise<CgDiscoveredToken[]> {
  const { status, json } = await cgFetch(
    "/onchain/networks/solana/trending_pools?include=base_token,dex&page=1"
  );
  if (status !== 200 || !Array.isArray(json?.data)) {
    throw new UpstreamError("coingecko", status, `trending pools lookup failed (HTTP ${status})`);
  }
  return extractDiscoveredTokens(json, limit);
}

/**
 * Live Solana pool/token search by ticker, name, or address (Demo + Pro).
 * GET /onchain/search/pools?query=...&network=solana&include=base_token,dex&page=1
 */
export async function cgSearchPools(query: string, limit = 8): Promise<CgDiscoveredToken[]> {
  const qs = new URLSearchParams({
    query,
    network: "solana",
    include: "base_token,dex",
    page: "1",
  });
  const { status, json } = await cgFetch(`/onchain/search/pools?${qs.toString()}`);
  if (status !== 200 || !Array.isArray(json?.data)) {
    throw new UpstreamError("coingecko", status, `pool search failed (HTTP ${status})`);
  }
  return extractDiscoveredTokens(json, limit);
}

export interface CgHoldersChartPoint {
  t: string;
  holders: number;
}

export interface CgHoldersChartResult {
  available: boolean;
  days: number;
  points: CgHoldersChartPoint[];
  startHolders: number | null;
  endHolders: number | null;
  deltaHolders: number | null;
  deltaPct: number | null;
  reason: string | null;
  transientError?: boolean;
}

/**
 * CoinGecko Onchain API (Analyst+): GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7
 * Downsamples cleanly to at most ~48 points for crisp chart rendering; degrades gracefully on Demo.
 */
export async function cgGetHoldersChart(mint: string, days = 7): Promise<CgHoldersChartResult> {
  const plan = coingeckoPlanInfo();
  if (!plan.holdersAvailable) {
    return {
      available: false,
      days,
      points: [],
      startHolders: null,
      endHolders: null,
      deltaHolders: null,
      deltaPct: null,
      reason: "CoinGecko holders_chart requires Analyst plan or above",
    };
  }
  try {
    const { status, json } = await cgFetch(
      `/onchain/networks/solana/tokens/${mint}/holders_chart?days=${Math.max(1, Math.min(30, days))}`
    );
    const raw = json?.data?.attributes?.token_holders_list;
    if (status !== 200 || !Array.isArray(raw) || raw.length === 0) {
      return {
        available: false,
        days,
        points: [],
        startHolders: null,
        endHolders: null,
        deltaHolders: null,
        deltaPct: null,
        reason: `CoinGecko holders_chart unavailable (HTTP ${status})`,
        transientError: status === 429 || status >= 500,
      };
    }
    const cleaned: CgHoldersChartPoint[] = raw
      .map((row: any) =>
        Array.isArray(row) && row.length >= 2 && Number.isFinite(Number(row[1]))
          ? { t: String(row[0]), holders: Number(row[1]) }
          : null
      )
      .filter((x: CgHoldersChartPoint | null): x is CgHoldersChartPoint => x != null);
    if (cleaned.length === 0) {
      return { available: false, days, points: [], startHolders: null, endHolders: null, deltaHolders: null, deltaPct: null, reason: "No numeric holder chart points returned" };
    }
    const startHolders = cleaned[0].holders;
    const endHolders = cleaned[cleaned.length - 1].holders;
    const deltaHolders = endHolders - startHolders;
    const deltaPct = startHolders > 0 ? (deltaHolders / startHolders) * 100 : null;
    // Downsample evenly to <= 48 points while preserving exact first & last points
    const maxPts = 48;
    let points = cleaned;
    if (cleaned.length > maxPts) {
      const step = (cleaned.length - 1) / (maxPts - 1);
      points = Array.from({ length: maxPts }, (_, i) => cleaned[Math.round(i * step)]);
    }
    return { available: true, days, points, startHolders, endHolders, deltaHolders, deltaPct, reason: null };
  } catch (e) {
    return {
      available: false,
      days,
      points: [],
      startHolders: null,
      endHolders: null,
      deltaHolders: null,
      deltaPct: null,
      reason: e instanceof Error ? e.message : "holders_chart request failed",
      transientError: true,
    };
  }
}

export interface CgTopTrader {
  address: string;
  realizedPnlUsd: number | null;
  unrealizedPnlUsd: number | null;
  totalBuyUsd: number | null;
  totalSellUsd: number | null;
  totalBuyCount: number | null;
  totalSellCount: number | null;
  avgBuyPriceUsd: number | null;
  avgSellPriceUsd: number | null;
  explorerUrl: string | null;
}

export interface CgTopTradersResult {
  available: boolean;
  traders: CgTopTrader[];
  reason: string | null;
  transientError?: boolean;
}

/**
 * CoinGecko Onchain API (Analyst+): GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=10
 */
export async function cgGetTopTraders(mint: string, limit = 10): Promise<CgTopTradersResult> {
  const plan = coingeckoPlanInfo();
  if (!plan.holdersAvailable) {
    return { available: false, traders: [], reason: "CoinGecko top_traders requires Analyst plan or above" };
  }
  try {
    const n = Math.max(1, Math.min(20, Math.floor(limit)));
    const { status, json } = await cgFetch(
      `/onchain/networks/solana/tokens/${mint}/top_traders?traders=${n}`
    );
    const list = json?.data?.attributes?.traders;
    if (status !== 200 || !Array.isArray(list)) {
      return { available: false, traders: [], reason: `CoinGecko top_traders unavailable (HTTP ${status})`, transientError: status === 429 || status >= 500 };
    }
    return {
      available: true,
      traders: list.slice(0, n).map((t: any) => ({
        address: String(t.address ?? ""),
        realizedPnlUsd: num(t.realized_pnl_usd),
        unrealizedPnlUsd: num(t.unrealized_pnl_usd),
        totalBuyUsd: num(t.total_buy_usd),
        totalSellUsd: num(t.total_sell_usd),
        totalBuyCount: num(t.total_buy_count),
        totalSellCount: num(t.total_sell_count),
        avgBuyPriceUsd: num(t.average_buy_price_usd),
        avgSellPriceUsd: num(t.average_sell_price_usd),
        explorerUrl: typeof t.explorer_url === "string" ? t.explorer_url : null,
      })),
      reason: null,
    };
  } catch (e) {
    return { available: false, traders: [], reason: e instanceof Error ? e.message : "top_traders request failed", transientError: true };
  }
}

export interface CgTokenMetaInfo {
  available: boolean;
  gtScore: number | null;
  holderCount: number | null;
  distribution: {
    top10Pct: number | null;
    rank11To20Pct: number | null;
    rank21To40Pct: number | null;
    restPct: number | null;
  } | null;
  lastUpdatedAt: string | null;
  transientError?: boolean;
}

/**
 * CoinGecko Onchain API: GET /onchain/networks/solana/tokens/{mint}/info
 * Surfaces GT Score, total holder count, and holder tier distribution (top 10 / 11-20 / 21-40 / rest).
 */
export async function cgGetTokenInfo(mint: string): Promise<CgTokenMetaInfo> {
  try {
    const { status, json } = await cgFetch(`/onchain/networks/solana/tokens/${mint}/info`);
    const a = json?.data?.attributes;
    if (status !== 200 || !a) {
      return { available: false, gtScore: null, holderCount: null, distribution: null, lastUpdatedAt: null, transientError: status === 429 || status >= 500 };
    }
    const dist = a.holders?.distribution_percentage;
    return {
      available: true,
      gtScore: num(a.gt_score),
      holderCount: num(a.holders?.count),
      distribution: dist
        ? {
            top10Pct: num(dist.top_10),
            rank11To20Pct: num(dist["11_20"]),
            rank21To40Pct: num(dist["21_40"]),
            restPct: num(dist.rest),
          }
        : null,
      lastUpdatedAt: a.holders?.last_updated ?? null,
    };
  } catch {
    return { available: false, gtScore: null, holderCount: null, distribution: null, lastUpdatedAt: null, transientError: true };
  }
}
