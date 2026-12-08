"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KNOWN_TOKENS, SOLANA_RWA_TOKENS, DEFAULT_MINT, isValidMint, isValidSolanaAddress } from "@/lib/tokens";
import {
  fmtUsd,
  fmtPct,
  fmtPrice,
  fmtDateTime,
  fmtTime,
  fmtUsdAdaptive,
  truncMint,
  shortfallTone,
  shortfallLabel,
} from "@/lib/math";
import {
  computeExitIntelligence,
  type MarketRegimeSummary,
  type PoolFragilitySummary,
} from "@/lib/fragility";
import { ExitCurveChart } from "@/components/ExitCurveChart";
import { OhlcvChart } from "@/components/OhlcvChart";
import { ShareCardButton } from "@/components/ShareCardButton";

interface DiscoveredToken {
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

const SAMPLE_WALLET_ADDRESS = "HcUQ11jpBUCj3tE2TdxR3JXtEbEaRqrxCe8h1pzQLM8q";
const DEX_COLORS = ["#10b981", "#38bdf8", "#a78bfa", "#f59e0b", "#f472b6", "#94a3b8"];

// ---- Types (mirror of server payloads; numbers are live, never fabricated) ----
interface AnalyzePayload {
  mint: string; symbol: string; name: string;
  token: { priceUsd: number | null; fdvUsd: number | null; marketCapUsd: number | null; volume24hUsd: number | null; priceChange24hPct: number | null; totalSupply: string | null };
  decimals: number | null;
  decimalsSources: { coingecko: number | null; solanaRpc: number | null; known: number | null };
  decimalsMatch: boolean | null;
  decimalsConflict: boolean;
  pools: { id: string; name: string; dex: string | null; reserveUsd: number | null; volume24hUsd: number | null; poolCreatedAt: string | null; lockedLiquidityPct: number | null; txns24h: { buys: number; sells: number; buyers: number; sellers: number } | null }[];
  topPool: null | {
    name: string; dex: string | null; reserveUsd: number | null; volume24hUsd: number | null;
    poolCreatedAt: string | null; lockedLiquidityPct: number | null;
    txns24h: { buys: number; sells: number; buyers: number; sellers: number } | null;
    trades: { kind: string; blockTimestamp: string | null; txHash: string | null; fromAddress: string | null; volumeUsd: number | null; priceUsd: number | null }[];
    ohlcv24h: { t: number; o: number; h: number; l: number; c: number; v: number }[];
    ohlcv7d?: { t: number; o: number; h: number; l: number; c: number; v: number }[];
  };
  fragility?: PoolFragilitySummary;
  regime?: MarketRegimeSummary;
  authorities?: {
    program: string | null;
    mintAuthority: string | null;
    freezeAuthority: string | null;
    mintAuthorityRevoked: boolean;
    freezeAuthorityRevoked: boolean;
    hasTransferFeeExtension?: boolean;
    hasPermanentDelegateExtension?: boolean;
  } | null;
  holdersAvailable: boolean;
  source: string; fetchedAt: string;
}

interface ExitRow {
  sizeUsd: number; tokensSold: number; outUsd: number; feeBps: number; feeUsd: number;
  executionShortfallPct: number; jupiterPriceImpactPct: number | null; router: string | null;
  effectivePriceUsd: number; referencePriceUsd: number; platformFeeBps: number | null;
  feeMint: string | null; outAmountField: string;
  poolOnly: { outUsd: number; impactPct: number } | null;
}

interface LadderEntry {
  thresholdPct: number; sizeUsd: number | null;
  kind: "verified" | "observed" | "capped" | "below-minimum" | "none";
  basis: string; maxTestedUsd: number; probesUsed: number; verifiedAtUsd: number | null;
}

interface ExitPayload {
  mint: string; symbol: string; priceUsd: number; decimals: number;
  rows: ExitRow[];
  unquotableSizes?: { sizeUsd: number; reason: string }[];
  ladder: LadderEntry[];
  probes: { sizeUsd: number; executionShortfallPct: number }[];
  maxTestedUsd: number;
  topPoolReserveUsd: number | null;
  source: string; fetchedAt: string; note: string;
}

interface ComparePayload {
  mints: string[]; sizes: number[];
  tokens: { mint: string; symbol: string; name: string; priceUsd: number; decimals: number; fdvUsd: number | null; volume24hUsd: number | null; topPoolReserveUsd: number | null; lockedLiquidityPct: number | null; rows: ExitRow[]; cheapestAt: { sizeUsd: number; isCheapest: boolean }[] }[];
  failed: { mint: string; error: string }[];
  cheapestBySize: { sizeUsd: number; mint: string; symbol: string; executionShortfallPct: number; outUsd: number }[];
  insights: string[]; source: string; fetchedAt: string;
}

interface WalletPayload {
  address: string; fetchedAt: string; source: string;
  holdings: { mint: string; symbol: string; name: string; balanceUi: number; balanceAtomic: string; priceUsd: number | null; valueUsd: number | null; decimals: number; pricingStatus: string; route: string; outUsd: number | null; executionShortfallPct: number | null; router: string | null; feeBps: number | null; isStablecoin: boolean; note: string | null }[];
  unsupported: { mint: string; symbol?: string; reason: string }[];
  issues: { mint: string; symbol?: string; kind: string; reason: string; status: number | null; retryable: boolean }[];
  coverage: {
    accountsScanned: number; mintsFound: number; pricedCount: number; quotedCount: number; stablecoinCount: number;
    pricingOmittedCount: number; quoteOmittedCount: number; scanTruncated: boolean; nativeSolIncluded: false;
    quoteCoveragePctOfMarketValue: number | null;
  };
  totals: {
    totalValueUsd: number; coveredValueUsd: number; existingStablecoinUsd: number; simulatedProceedsUsd: number; totalProceedsUsd: number;
    totalShortfallPct: number | null; simulatedShortfallPct: number | null; quotedCount: number;
    holdingCount: number; discoveredCount: number; pricingOmittedCount: number; quoteOmittedCount: number; coveragePct: number;
  };
  complete: boolean;
  note: string;
}

interface ConcentrationPayload {
  mint: string; symbol: string; fetchedAt: string; source: string;
  sourceKind: "coingecko-top-holders" | "solana-rpc-token-accounts" | "unavailable";
  coinGeckoHoldersAvailable: boolean;
  coinGeckoHoldersReason: string | null;
  coinGeckoLastUpdatedAt: string | null;
  accounts: { address: string; uiAmount: number; sharePctOfSupply: number | null; rank: number; label: string | null; valueUsd: number | null; accountType: "wallet-address" | "token-account" | "unknown"; ownerAuthority: string | null; beneficialOwnership: "unverified" }[];
  top1SharePct: number | null; top3SharePct: number | null; top5SharePct: number | null; top10SharePct: number | null;
  totalSupplyUi: number | null;
  lpAccountCount?: number;
  largestNonLpHolder?: { rank: number; address: string; uiAmount: number; sharePctOfSupply: number | null; valueUsd: number | null; label: string | null } | null;
  holdersChart?: {
    available: boolean; days: number;
    points: { t: string; holders: number }[];
    startHolders: number | null; endHolders: number | null; deltaHolders: number | null; deltaPct: number | null;
  } | null;
  topTraders?: {
    available: boolean;
    traders: { address: string; realizedPnlUsd: number | null; unrealizedPnlUsd: number | null; totalBuyUsd: number | null; totalSellUsd: number | null; totalBuyCount: number | null; totalSellCount: number | null; avgBuyPriceUsd: number | null; avgSellPriceUsd: number | null; explorerUrl: string | null }[];
  } | null;
  tokenMeta?: {
    available: boolean;
    gtScore: number | null;
    holderCount: number | null;
    distribution: { top10Pct: number | null; rank11To20Pct: number | null; rank21To40Pct: number | null; restPct: number | null } | null;
    lastUpdatedAt: string | null;
  } | null;
  note: string; ownershipCaveat: string;
}

function fmtNum(n: number | null | undefined, dp = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function fmtUsdFull(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(2) + "K";
  return fmtUsd(n);
}
function timeAgo(iso: string | null): string {
  if (!iso) return "—";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function dataAgeSeconds(iso: string | null): number {
  if (!iso) return 0;
  return Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
}
function poolAgeDays(createdAt: string | null): string {
  if (!createdAt) return "—";
  const d = Math.floor((Date.now() - new Date(createdAt).getTime()) / 86400000);
  if (d < 1) return "<1 day";
  return d === 1 ? "1 day" : `${d} days`;
}
/** Shortfall display: positive = cost, negative = price improvement. */
function fmtShortfall(p: number): string {
  return (p > 0 ? "+" : "") + fmtPct(p);
}
function shortfallClass(p: number | null | undefined): string {
  switch (shortfallTone(p)) {
    case "severe": return "text-red-400";
    case "cost": return "text-amber-300";
    case "improvement": return "text-emerald-300";
    default: return "text-slate-300";
  }
}
function ladderKindLabel(l: LadderEntry): string {
  if (l.kind === "capped") return `at least ${fmtUsd(l.sizeUsd ?? 0, 0)} — max tested size still fits, not a true maximum`;
  if (l.kind === "verified") return `${fmtUsd(l.sizeUsd ?? 0, 0)} (verified by a live quote at ${fmtUsd(l.verifiedAtUsd ?? 0, 0)})`;
  if (l.kind === "observed") return `${fmtUsd(l.sizeUsd ?? 0, 0)} (largest probed size that fits)`;
  if (l.kind === "below-minimum") return "— (smallest probe already exceeds the threshold)";
  return "—";
}
function walletRouteLabel(h: WalletPayload["holdings"][number]): string {
  if (h.isStablecoin) return "existing USDC (nominal)";
  switch (h.route) {
    case "ok": return "quoted";
    case "no-route": return "no route";
    case "not-quoted": return "not quoted (cap)";
    case "quote-error": return "quote temporarily unavailable";
    case "pricing-unavailable": return "price temporarily unavailable";
    case "unpriced": return "unpriced (not zero)";
    case "pricing-omitted": return "beyond pricing bound";
    case "decimals-conflict": return "decimals conflict";
    default: return h.route;
  }
}

const COMPARE_COLORS = ["#10b981", "#38bdf8", "#f59e0b", "#f472b6", "#a78bfa"];

export default function Dashboard() {
  const [mint, setMint] = useState(DEFAULT_MINT);
  const [mintInput, setMintInput] = useState("");
  const [mintInputError, setMintInputError] = useState<string | null>(null);
  const [analyze, setAnalyze] = useState<AnalyzePayload | null>(null);
  const [exit, setExit] = useState<ExitPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [exitLoading, setExitLoading] = useState(true);
  const [exitError, setExitError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [cacheHit, setCacheHit] = useState(false);
  const [presetTab, setPresetTab] = useState<"core" | "rwa" | "trending">("core");
  const [customSize, setCustomSize] = useState("25000");
  const [customRow, setCustomRow] = useState<ExitRow | null>(null);
  const [customLoading, setCustomLoading] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const customTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const customTouched = useRef(false);
  const bootstrapped = useRef(false);
  // P1 state
  const [compare, setCompare] = useState<ComparePayload | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [compareMints, setCompareMints] = useState(KNOWN_TOKENS.map((t) => t.mint).join(", "));
  const [walletInput, setWalletInput] = useState("");
  const [wallet, setWallet] = useState<WalletPayload | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [showAllWalletHoldings, setShowAllWalletHoldings] = useState(false);
  const [concentration, setConcentration] = useState<ConcentrationPayload | null>(null);
  const [concLoading, setConcLoading] = useState(false);
  const [concTab, setConcTab] = useState<"holders" | "traders">("holders");
  const [showAllHolders, setShowAllHolders] = useState(false);
  const [briefBusy, setBriefBusy] = useState(false);
  // Rank-1 discovery + search state (live CoinGecko Onchain API)
  const [trending, setTrending] = useState<DiscoveredToken[]>([]);
  const [searchResults, setSearchResults] = useState<DiscoveredToken[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const loadGen = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  const customGen = useRef(0);
  const customAbort = useRef<AbortController | null>(null);
  const compareGen = useRef(0);
  const compareAbort = useRef<AbortController | null>(null);
  const walletGen = useRef(0);
  const walletAbort = useRef<AbortController | null>(null);

  const loadExitOnly = useCallback(async (m: string, signal?: AbortSignal, gen?: number) => {
    const myGen = gen ?? loadGen.current;
    setExitLoading(true);
    setExitError(null);
    try {
      const qs = new URLSearchParams({ mint: m });
      const eRes = await fetch(`/api/exit?${qs.toString()}&sizes=1000,10000,50000`, { signal });
      const e = await eRes.json();
      if (myGen !== loadGen.current) return;
      if (!eRes.ok) throw new Error(e.error || "Jupiter quote request failed");
      if (e.data?.mint && e.data.mint !== m) return;
      setExit(e.data);
      if (e.cacheHit) setCacheHit(true);
    } catch (err) {
      if (myGen !== loadGen.current || (err instanceof DOMException && err.name === "AbortError")) return;
      setExitError(err instanceof Error ? err.message : "Jupiter quote unavailable for this token");
    } finally {
      if (myGen === loadGen.current) setExitLoading(false);
    }
  }, []);

  const load = useCallback(async (m: string) => {
    const gen = ++loadGen.current;
    loadAbort.current?.abort();
    const ctrl = new AbortController();
    loadAbort.current = ctrl;
    setLoading(true);
    setExitLoading(true);
    setConcLoading(true);
    setError(null);
    setExitError(null);
    setStale(false);
    const qs = new URLSearchParams({ mint: m });

    // Progressive decoupled loading: CoinGecko + Solana RPC analysis renders in ~1.5s
    // without blocking on Jupiter ladder quotes or RPC largest-account scans.
    const analyzeTask = (async () => {
      try {
        const aRes = await fetch(`/api/analyze?${qs.toString()}`, { signal: ctrl.signal });
        const a = await aRes.json();
        if (gen !== loadGen.current) return;
        if (!aRes.ok) throw new Error(a.error || "CoinGecko request failed");
        if (a.data?.mint && a.data.mint !== m) return;
        setAnalyze(a.data);
        if (a.cacheHit) setCacheHit(true);
      } catch (err) {
        if (gen !== loadGen.current || (err instanceof DOMException && err.name === "AbortError")) return;
        setError(err instanceof Error ? err.message : "Failed to load live data");
        setStale(true);
      } finally {
        if (gen === loadGen.current) setLoading(false);
      }
    })();

    const exitTask = loadExitOnly(m, ctrl.signal, gen);

    const concTask = (async () => {
      try {
        const cRes = await fetch(`/api/concentration?${qs.toString()}`, { signal: ctrl.signal });
        const c = await cRes.json();
        if (gen !== loadGen.current) return;
        if (cRes.ok && c.data) setConcentration(c.data);
        else setConcentration(null);
      } catch (err) {
        if (gen !== loadGen.current || (err instanceof DOMException && err.name === "AbortError")) return;
        setConcentration(null);
      } finally {
        if (gen === loadGen.current) setConcLoading(false);
      }
    })();

    await Promise.allSettled([analyzeTask, exitTask, concTask]);
  }, [loadExitOnly]);

  useEffect(() => {
    // Deep links: /?mint=<mint> is used by the report and embed pages. On the
    // first effect run, adopt the query mint before firing the live load so a
    // deep link does not fetch the default token first. An invalid encoded
    // mint is rejected before any internal request.
    if (!bootstrapped.current) {
      bootstrapped.current = true;
      const q = new URLSearchParams(window.location.search).get("mint");
      if (q && !isValidMint(q)) {
        setAnalyze(null);
        setExit(null);
        setConcentration(null);
        setLoading(false);
        setExitLoading(false);
        setError("Invalid mint in the URL (need a base58 Solana address decoding to 32 bytes). No request was sent.");
        return;
      }
      if (q && q !== mint) {
        setMint(q);
        return;
      }
    }
    setAnalyze(null);
    setExit(null);
    setConcentration(null);
    setConcTab("holders");
    setShowAllHolders(false);
    setCacheHit(false);
    setError(null);
    setExitError(null);
    load(mint);
    setCustomRow(null);
    setCustomError(null);
    customTouched.current = false;
    customGen.current++;
    customAbort.current?.abort();
    setCompare(null);
  }, [mint, load]);

  const chooseMint = useCallback((m: string) => {
    setMint(m);
    setSearchResults([]);
    if (SOLANA_RWA_TOKENS.some((t) => t.mint === m)) setPresetTab("rwa");
    else if (KNOWN_TOKENS.some((t) => t.mint === m)) setPresetTab("core");
    const url = new URL(window.location.href);
    url.searchParams.set("mint", m);
    window.history.replaceState({}, "", url);
  }, []);

  // Load live trending Solana long-tail tokens from CoinGecko Onchain API on mount
  useEffect(() => {
    let active = true;
    fetch("/api/discover")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (active && Array.isArray(j?.data?.tokens)) setTrending(j.data.tokens.slice(0, 8));
      })
      .catch(() => {
        /* non-blocking discovery strip */
      });
    return () => {
      active = false;
    };
  }, []);

  // Live ticker/name search via CoinGecko /onchain/search/pools when input is not a full mint
  useEffect(() => {
    const q = mintInput.trim();
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchAbort.current?.abort();
    if (q.length < 2 || isValidMint(q)) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    searchTimer.current = setTimeout(async () => {
      const ctrl = new AbortController();
      searchAbort.current = ctrl;
      setSearchLoading(true);
      try {
        const r = await fetch(`/api/discover?${new URLSearchParams({ q }).toString()}`, { signal: ctrl.signal });
        const j = await r.json();
        if (r.ok && Array.isArray(j?.data?.tokens)) setSearchResults(j.data.tokens);
        else setSearchResults([]);
      } catch {
        setSearchResults([]);
      } finally {
        setSearchLoading(false);
      }
    }, 350);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
      searchAbort.current?.abort();
    };
  }, [mintInput]);

  // Custom size: debounced quote-only call. Ladder is disabled so one
  // position size costs one Jupiter quote, not the full ladder probe.
  useEffect(() => {
    if (!customTouched.current) return;
    const size = Number(customSize);
    const gen = ++customGen.current;
    customAbort.current?.abort();
    if (!Number.isFinite(size) || size < 10 || size > 1_000_000 || !mint) {
      setCustomRow(null);
      setCustomError(null);
      setCustomLoading(false);
      return;
    }
    if (customTimer.current) clearTimeout(customTimer.current);
    customTimer.current = setTimeout(async () => {
      if (gen !== customGen.current) return;
      const ctrl = new AbortController();
      customAbort.current = ctrl;
      setCustomLoading(true);
      setCustomError(null);
      setCustomRow(null);
      try {
        const qs = new URLSearchParams({ mint, sizes: String(Math.floor(size)), ladder: "0" });
        const r = await fetch(`/api/exit?${qs.toString()}`, { signal: ctrl.signal });
        const j = await r.json();
        if (gen !== customGen.current) return;
        if (!r.ok) throw new Error(j.error || "Quote failed");
        if (j.data?.mint && j.data.mint !== mint) return;
        if (j.data?.rows?.[0]) setCustomRow(j.data.rows[0]);
        else throw new Error("No quote returned for this size");
      } catch (err) {
        if (gen !== customGen.current || (err instanceof DOMException && err.name === "AbortError")) return;
        setCustomError(err instanceof Error ? err.message : "Quote failed");
      } finally {
        if (gen === customGen.current) setCustomLoading(false);
      }
    }, 800);
    return () => {
      if (customTimer.current) clearTimeout(customTimer.current);
      customAbort.current?.abort();
    };
  }, [customSize, mint]);

  const loadCompareMints = useCallback(async (rawInput: string) => {
    const mints = rawInput.split(",").map((s) => s.trim()).filter(Boolean);
    if (mints.length < 2 || mints.length > 5) {
      setCompareError("Compare 2–5 mint addresses, comma-separated.");
      return;
    }
    if (mints.some((m) => !isValidMint(m))) {
      setCompareError("One of the mint addresses is not a valid Solana mint (base58, 32 bytes).");
      return;
    }
    const gen = ++compareGen.current;
    compareAbort.current?.abort();
    const ctrl = new AbortController();
    compareAbort.current = ctrl;
    setCompareLoading(true);
    setCompareError(null);
    setCompare(null);
    try {
      const qs = new URLSearchParams({ mints: mints.join(","), sizes: "1000,10000,50000" });
      const r = await fetch(`/api/compare?${qs.toString()}`, { signal: ctrl.signal });
      const j = await r.json();
      if (gen !== compareGen.current) return;
      if (!r.ok) throw new Error(j.error || "Compare request failed");
      setCompare(j.data);
    } catch (err) {
      if (gen !== compareGen.current || (err instanceof DOMException && err.name === "AbortError")) return;
      setCompareError(err instanceof Error ? err.message : "Compare failed");
    } finally {
      if (gen === compareGen.current) setCompareLoading(false);
    }
  }, []);

  const loadCompare = useCallback(() => loadCompareMints(compareMints), [loadCompareMints, compareMints]);

  const loadWalletAddress = useCallback(async (rawAddr: string) => {
    const addr = rawAddr.trim();
    if (!isValidSolanaAddress(addr)) {
      setWalletError("Enter a valid Solana wallet address (base58, 32 bytes). Read-only — no signing, no connection.");
      return;
    }
    const gen = ++walletGen.current;
    walletAbort.current?.abort();
    const ctrl = new AbortController();
    walletAbort.current = ctrl;
    setWalletLoading(true);
    setWalletError(null);
    setWallet(null);
    setShowAllWalletHoldings(false);
    try {
      const qs = new URLSearchParams({ address: addr });
      const r = await fetch(`/api/wallet?${qs.toString()}`, { signal: ctrl.signal });
      const j = await r.json();
      if (gen !== walletGen.current) return;
      if (!r.ok) throw new Error(j.error || "Wallet lookup failed");
      if (j.data?.address && j.data.address !== addr) return;
      setWallet(j.data);
    } catch (err) {
      if (gen !== walletGen.current || (err instanceof DOMException && err.name === "AbortError")) return;
      setWalletError(err instanceof Error ? err.message : "Wallet lookup failed");
    } finally {
      if (gen === walletGen.current) setWalletLoading(false);
    }
  }, []);

  const loadWallet = useCallback(() => loadWalletAddress(walletInput), [loadWalletAddress, walletInput]);

  const downloadBrief = useCallback(async () => {
    setBriefBusy(true);
    try {
      const params = new URLSearchParams({ mint, format: "md" });
      if (wallet) params.set("wallet", wallet.address);
      const r = await fetch(`/api/brief?${params.toString()}`);
      if (!r.ok) throw new Error("Brief request failed");
      const md = await r.text();
      const blob = new Blob([md], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `exitreality-brief-${analyze?.symbol ?? "token"}-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      /* brief download failed — user can retry; nothing was fabricated */
    } finally {
      setBriefBusy(false);
    }
  }, [mint, wallet, analyze]);

  const symbol = analyze?.symbol ?? "?";
  const topPool = analyze?.topPool ?? null;
  const fetchedAt = analyze?.fetchedAt ?? exit?.fetchedAt ?? null;
  const isStaleData = fetchedAt ? dataAgeSeconds(fetchedAt) > 120 : false;

  const compareChart = useMemo(() => {
    if (!compare || compare.tokens.length === 0) return null;
    const sizes = compare.sizes;
    const maxS = Math.max(...compare.tokens.flatMap((t) => t.rows.map((r) => Math.max(r.executionShortfallPct, 0))), 0.1);
    const W = 520, H = 180, padL = 44, padR = 28, padB = 24, padT = 12;
    const x = (i: number) => padL + (i / Math.max(sizes.length - 1, 1)) * (W - padL - padR);
    const y = (v: number) => padT + (1 - Math.max(v, 0) / maxS) * (H - padT - padB);
    const lines = compare.tokens.map((t, ti) => ({
      symbol: t.symbol,
      color: COMPARE_COLORS[ti % COMPARE_COLORS.length],
      d: sizes.map((s, i) => {
        const row = t.rows.find((r) => r.sizeUsd === s);
        const v = row ? row.executionShortfallPct : null;
        return v == null ? null : `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      }).filter(Boolean).join(" "),
      points: sizes.map((s, i) => {
        const row = t.rows.find((r) => r.sizeUsd === s);
        return row ? { x: x(i), y: y(row.executionShortfallPct), v: row.executionShortfallPct } : null;
      }).filter(Boolean) as { x: number; y: number; v: number }[],
    }));
    return { W, H, lines, sizes, maxS, x, y };
  }, [compare]);

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard unavailable — user can select manually */
    }
  };

  const reportUrl = typeof window !== "undefined"
    ? `${window.location.origin}/report?${new URLSearchParams({ mint }).toString()}`
    : `/report?${new URLSearchParams({ mint }).toString()}`;
  const embedUrl = typeof window !== "undefined"
    ? `${window.location.origin}/embed?${new URLSearchParams({ mint }).toString()}`
    : `/embed?${new URLSearchParams({ mint }).toString()}`;
  const iframeSnippet = `<iframe src="${embedUrl}" width="100%" height="470" frameborder="0" loading="lazy" title="ExitReality — ${symbol} exit liquidity"></iframe>`;
  const inspectWalletFromHolder = useCallback((addr: string) => {
    setWalletInput(addr);
    loadWalletAddress(addr);
    if (typeof document !== "undefined") {
      document.querySelector("#wallet")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [loadWalletAddress]);

  const xSummary = useMemo(() => {
    if (!analyze) return "";
    const parts = (exit?.rows ?? []).map(
      (r) => `${fmtUsd(r.sizeUsd, 0)} → ${fmtUsd(r.outUsd)} (${fmtShortfall(r.executionShortfallPct)} shortfall)`
    );
    return `ExitReality — $${symbol}: price ${fmtPrice(analyze.token.priceUsd)} · FDV ${fmtUsdFull(analyze.token.fdvUsd)} · Top pool reserve ${fmtUsdFull(topPool?.reserveUsd ?? null)}\n` +
      (parts.length > 0 ? `Selling $${symbol} → USDC (Jupiter v2, quote-only): ${parts.join(", ")}\n` : "") +
      `Live data: CoinGecko + Jupiter. ${reportUrl}`;
  }, [analyze, exit, symbol, topPool, reportUrl]);

  const buys = topPool?.txns24h?.buys ?? 0;
  const sells = topPool?.txns24h?.sells ?? 0;
  const buyShare = buys + sells > 0 ? (buys / (buys + sells)) * 100 : null;
  const lockedPct = topPool?.lockedLiquidityPct;
  const fragility = analyze?.fragility ?? null;
  const regime = analyze?.regime ?? null;
  const exitIntel = useMemo(
    () =>
      analyze && exit
        ? computeExitIntelligence(analyze.token.fdvUsd, exit.ladder, exit.rows, topPool?.reserveUsd ?? null)
        : null,
    [analyze, exit, topPool]
  );

  const whaleOverhang = useMemo(() => {
    const whale = concentration?.largestNonLpHolder;
    const cap5 = exitIntel?.exitCapacity5PctUsd;
    if (!whale?.valueUsd || whale.valueUsd <= 0 || !cap5 || cap5 <= 0) return null;
    return {
      whale,
      multiple: whale.valueUsd / cap5,
      isUpperBound: Boolean(exitIntel?.paperToExitIsUpperBound),
      cap5,
    };
  }, [concentration, exitIntel]);

  const xThread = useMemo(() => {
    if (!analyze) return "";
    const mult = exitIntel?.paperToExitMultiple != null
      ? `${exitIntel.paperToExitIsUpperBound ? "≤" : ""}${Math.round(exitIntel.paperToExitMultiple).toLocaleString()}×`
      : "n/a";
    const cap5 = exitIntel?.exitCapacity5PctUsd != null
      ? `${exitIntel.paperToExitIsUpperBound ? "≥" : ""}${fmtUsdFull(exitIntel.exitCapacity5PctUsd)}`
      : "n/a";
    const rowLines = (exit?.rows ?? [])
      .map((r) => `• ${fmtUsd(r.sizeUsd, 0)} → ${fmtUsd(r.outUsd)} (${fmtShortfall(r.executionShortfallPct)})`)
      .join("\n");
    const post1 =
      `1/3 Paper FDV vs. Exit Reality on $${symbol} (live Solana forensics):\n` +
      `Price ${fmtPrice(analyze.token.priceUsd)} · Paper FDV ${fmtUsdFull(analyze.token.fdvUsd)}\n` +
      `Paper-to-Exit Multiple (≤5%): ${mult} (${cap5} exits ≤5%)\n` +
      `Tracked depth: ${fragility ? `${fmtUsdFull(fragility.totalTrackedReserveUsd)} across ${fragility.poolCount} pools / ${fragility.dexCount} DEXes (HHI ${fragility.poolHhi ?? "—"})` : "n/a"}`;
    const post2 =
      `2/3 Live Jupiter v2 quote-only exit simulation ($${symbol} → USDC):\n` +
      `${rowLines || "No live route available"}\n` +
      (whaleOverhang
        ? `Whale stress: #1 non-LP-labeled address (${fmtUsdFull(whaleOverhang.whale.valueUsd)}) = ${whaleOverhang.isUpperBound ? "≤" : ""}${whaleOverhang.multiple.toFixed(1)}× entire ≤5% exit capacity (may include unlabeled LP/CEX/custodian).`
        : `Top-pool locked share: ${lockedPct != null ? fmtPct(lockedPct, 2) : "n/a"}.`);
    const post3 =
      `3/3 On-chain & holder context:\n` +
      (concentration?.holdersChart?.deltaPct != null
        ? `7d holder growth: ${concentration.holdersChart.startHolders?.toLocaleString()} → ${concentration.holdersChart.endHolders?.toLocaleString()} (${concentration.holdersChart.deltaPct >= 0 ? "+" : ""}${concentration.holdersChart.deltaPct.toFixed(1)}%)\n`
        : "") +
      (concentration?.top10SharePct != null ? `Top 10 holders: ${fmtPct(concentration.top10SharePct)} of supply\n` : "") +
      `Full live report (Data by CoinGecko API + Jupiter v2 + Solana RPC):\n${reportUrl}`;
    return `${post1}\n\n---\n\n${post2}\n\n---\n\n${post3}`;
  }, [analyze, exit, exitIntel, fragility, whaleOverhang, lockedPct, concentration, symbol, reportUrl]);

  const isToken2022 = analyze?.authorities?.program === "spl-token-2022";
  const isRegulatedRwa = isToken2022 && SOLANA_RWA_TOKENS.some((t) => t.mint === mint);

  return (
    <main className="mx-auto max-w-6xl px-4 py-4 sm:px-6 sm:py-5">
      {/* Header — compact single-row on desktop */}
      <header className="mb-3.5 flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-lg font-black text-emerald-950">⇄</div>
          <div>
            <h1 className="text-xl font-black tracking-tight sm:text-2xl">ExitReality</h1>
            <p className="text-xs text-slate-400">What can you actually exit for? — Solana exit-liquidity forensics</p>
          </div>
        </div>
        <div className="flex flex-col gap-1.5 lg:items-end">
          <div className="flex flex-wrap items-center gap-1.5 lg:flex-nowrap">
            <button className="btn !min-h-9 !px-3 !py-1.5 text-xs whitespace-nowrap" onClick={() => load(mint)} disabled={loading}>
              {loading ? "Refreshing…" : "↻ Refresh"}
            </button>
            {analyze && exit && (
              <ShareCardButton
                symbol={symbol}
                mint={mint}
                priceUsd={analyze.token.priceUsd}
                fdvUsd={analyze.token.fdvUsd}
                fetchedAt={fetchedAt}
                rows={exit.rows}
                probes={exit.probes}
                fragility={fragility}
                intel={exitIntel}
                compact
              />
            )}
            {analyze ? (
              <a className="btn !min-h-9 !px-3 !py-1.5 text-xs whitespace-nowrap" href={reportUrl}>Report →</a>
            ) : (
              <span className="btn !min-h-9 !px-3 !py-1.5 text-xs whitespace-nowrap cursor-not-allowed opacity-40" aria-disabled="true">Report →</span>
            )}
            <button className="btn !min-h-9 !px-3 !py-1.5 text-xs whitespace-nowrap" onClick={downloadBrief} disabled={briefBusy || !analyze}>
              {briefBusy ? "Building…" : "⬇ Brief (.md)"}
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            {fetchedAt ? <>{`${fmtDateTime(fetchedAt)} (${timeAgo(fetchedAt)})`}</> : error ? "Last attempt failed." : "Fetching live data…"}
            {cacheHit && <span className="ml-1.5 inline-block whitespace-nowrap rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">cached 60s</span>}
            {(stale || isStaleData) && <span className="ml-1.5 inline-block whitespace-nowrap rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">stale — refresh</span>}
            <span className="mx-1.5 text-slate-600">·</span>
            <span className="font-semibold text-slate-300">
              Data by <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>
            </span>
            <span className="text-slate-500"> · Jupiter v2 (quote-only) · Solana RPC</span>
          </p>
        </div>
      </header>

      {error && (
        <div className="card mb-4 border-red-500/50 p-4">
          <p className="font-semibold text-red-300">Live data unavailable</p>
          <p className="mt-1 text-sm text-slate-300">{error}</p>
          <p className="mt-1 text-xs text-slate-400">No numbers were fabricated. Retry when the upstream recovers.</p>
          <button className="btn btn-primary mt-3" onClick={() => load(mint)}>Retry</button>
        </div>
      )}

      {/* Section quick-jump nav (matches exact DOM section order) */}
      <nav aria-label="Dashboard sections" className="mb-3 flex flex-wrap gap-1.5 text-xs">
        {[
          ["#overview", "Exit Reality"],
          ["#exit-sim", "Exit Curve & Ladder"],
          ["#fragility", "Multi-Pool Fragility"],
          ["#compare", "Compare"],
          ["#wallet", "Wallet Forensics"],
          ["#concentration", "Concentration"],
          ["#share", "Share & Embed"],
        ].map(([href, label]) => (
          <a key={href} href={href} className="rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1 font-semibold text-slate-300 transition hover:border-emerald-500/60 hover:text-emerald-300">
            {label}
          </a>
        ))}
      </nav>

      {/* Compact single-strip token selector + tabbed RWA/Trending + CoinGecko live search */}
      <section className="card mb-4 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/70 p-0.5 text-xs font-semibold" role="tablist" aria-label="Token discovery categories">
            <button
              type="button"
              role="tab"
              aria-selected={presetTab === "core"}
              onClick={() => setPresetTab("core")}
              className={`rounded-md px-2.5 py-1 transition ${presetTab === "core" ? "bg-emerald-500 text-emerald-950 font-bold" : "text-slate-300 hover:text-white"}`}
            >
              Core
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={presetTab === "rwa"}
              onClick={() => setPresetTab("rwa")}
              className={`rounded-md px-2.5 py-1 transition ${presetTab === "rwa" ? "bg-sky-400 text-slate-950 font-bold" : "text-slate-300 hover:text-white"}`}
            >
              xStocks RWAs
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={presetTab === "trending"}
              onClick={() => setPresetTab("trending")}
              className={`rounded-md px-2.5 py-1 transition ${presetTab === "trending" ? "bg-emerald-400 text-slate-950 font-bold" : "text-slate-300 hover:text-white"}`}
            >
              Trending {trending.length > 0 ? `(${trending.length})` : ""}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {presetTab === "core" && KNOWN_TOKENS.map((t) => (
              <button
                key={t.mint}
                type="button"
                onClick={() => chooseMint(t.mint)}
                className={`min-h-9 rounded-lg px-3 py-1.5 text-xs font-bold transition ${mint === t.mint ? "bg-emerald-500 text-emerald-950" : "bg-slate-800 text-slate-200 hover:bg-slate-700"}`}
              >
                {t.symbol}
              </button>
            ))}
            {presetTab === "rwa" && SOLANA_RWA_TOKENS.map((t) => (
              <button
                key={t.mint}
                type="button"
                onClick={() => chooseMint(t.mint)}
                title={t.name}
                className={`min-h-9 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  mint === t.mint
                    ? "border-sky-400 bg-sky-500/20 text-sky-200"
                    : "border-slate-700/80 bg-slate-900/70 text-slate-200 hover:border-sky-500/50 hover:bg-slate-800"
                }`}
              >
                ${t.symbol}
              </button>
            ))}
            {presetTab === "trending" && (trending.length > 0 ? trending.map((t) => (
              <button
                key={t.mint}
                type="button"
                onClick={() => chooseMint(t.mint)}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition ${
                  mint === t.mint
                    ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                    : "border-slate-700/80 bg-slate-900/70 text-slate-200 hover:border-emerald-500/50 hover:bg-slate-800"
                }`}
              >
                <span className="font-bold">${t.symbol}</span>
                {t.reserveUsd != null && <span className="text-[10px] tabular-nums text-slate-400">LP {fmtUsdFull(t.reserveUsd)}</span>}
              </button>
            )) : (
              <span className="text-xs text-slate-400">Loading live CoinGecko trending Solana pools…</span>
            ))}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="mono text-[11px]" title={mint}>{truncMint(mint)}</span>
            <button className="btn !min-h-8 !px-2 !py-0.5 text-[11px]" onClick={() => copy("mint", mint)}>{copied === "mint" ? "Copied ✓" : "Copy"}</button>
            {analyze && (
              <span className="hidden sm:inline">
                Decimals <b className="text-slate-200">{analyze.decimals ?? "—"}</b>
                {analyze.decimalsMatch === true && <span className="ml-1 text-emerald-400">✓ CG=RPC</span>}
                {analyze.decimalsMatch === false && <span className="ml-1 text-red-400">⚠ CG≠RPC</span>}
              </span>
            )}
          </div>
        </div>

        <div className="relative mt-2.5 flex flex-wrap gap-2">
          <input
            className="input !min-h-10 min-w-0 flex-1 !py-1.5 text-sm"
            value={mintInput}
            onChange={(e) => { setMintInput(e.target.value); setMintInputError(null); }}
            placeholder="Search any Solana token by ticker (e.g. WIF, POPCAT, SPYx) or paste 32-byte mint…"
            aria-label="Search Solana token or paste mint address"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
          />
          <button
            className="btn btn-primary !min-h-10 !px-4 !py-1.5 text-xs"
            onClick={() => {
              const m = mintInput.trim();
              if (isValidMint(m)) {
                chooseMint(m);
                return;
              }
              if (searchResults.length > 0) {
                chooseMint(searchResults[0].mint);
                setMintInput("");
                return;
              }
              setMintInputError("Enter a valid 32-byte Solana mint address or select a live CoinGecko search match.");
            }}
          >
            Load token →
          </button>
        </div>

        {(searchLoading || searchResults.length > 0) && (
          <div className="mt-2 rounded-xl border border-slate-700 bg-slate-950/95 p-2">
            {searchLoading ? (
              <p className="px-2 py-1 text-xs text-slate-400">Searching Solana pools via CoinGecko Onchain API…</p>
            ) : (
              <ul className="divide-y divide-slate-800/80">
                {searchResults.map((tok) => (
                  <li key={tok.mint}>
                    <button
                      type="button"
                      onClick={() => { chooseMint(tok.mint); setMintInput(""); setSearchResults([]); }}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-xs hover:bg-slate-800/80"
                    >
                      <span className="min-w-0">
                        <b className="text-slate-100">${tok.symbol}</b>
                        <span className="ml-2 text-slate-400">{tok.name}</span>
                        <span className="mono ml-2 text-[11px] text-slate-500">{truncMint(tok.mint)}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-slate-300">
                        {tok.dex ? <span className="mr-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">{tok.dex}</span> : null}
                        LP {fmtUsdFull(tok.reserveUsd)} · FDV {fmtUsdFull(tok.fdvUsd)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {mintInputError && <p className="mt-1.5 text-xs text-red-300">{mintInputError}</p>}

        {analyze?.authorities && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-slate-800/70 pt-2 text-[11px]">
            <span className="mono break-all text-slate-500">Mint: {mint}</span>
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {analyze.authorities.program && (
                <span className="rounded bg-slate-800 px-2 py-0.5 font-semibold text-slate-300">
                  {isToken2022 ? "Token-2022" : "SPL Token"}
                </span>
              )}
              <span
                className={`rounded px-2 py-0.5 font-semibold ${
                  analyze.authorities.mintAuthorityRevoked
                    ? "bg-emerald-500/15 text-emerald-300"
                    : isRegulatedRwa
                    ? "bg-sky-500/15 text-sky-300"
                    : "bg-amber-500/15 text-amber-300"
                }`}
                title={
                  analyze.authorities.mintAuthorityRevoked
                    ? "On-chain mint authority is null (revoked) — supply cannot be inflated."
                    : `Active mint authority (${analyze.authorities.mintAuthority}). Expected for regulated Token-2022 RWAs; dilution risk on memecoins.`
                }
              >
                {analyze.authorities.mintAuthorityRevoked
                  ? "✓ Mint Revoked"
                  : isRegulatedRwa
                  ? "ℹ Issuer-managed Mint (Token-2022)"
                  : "⚠ Mint Authority Active"}
              </span>
              <span
                className={`rounded px-2 py-0.5 font-semibold ${
                  analyze.authorities.freezeAuthorityRevoked
                    ? "bg-emerald-500/15 text-emerald-300"
                    : isRegulatedRwa
                    ? "bg-sky-500/15 text-sky-300"
                    : "bg-amber-500/15 text-amber-300"
                }`}
                title={
                  analyze.authorities.freezeAuthorityRevoked
                    ? "On-chain freeze authority is null (revoked) — token accounts cannot be frozen."
                    : `Active freeze authority (${analyze.authorities.freezeAuthority}). Standard for regulated RWAs/stablecoins; exit-freeze risk on unverified tokens.`
                }
              >
                {analyze.authorities.freezeAuthorityRevoked
                  ? "✓ Freeze Revoked"
                  : isRegulatedRwa
                  ? "ℹ Issuer-managed Freeze (Token-2022)"
                  : "⚠ Freeze Authority Active"}
              </span>
              {analyze.authorities.hasTransferFeeExtension && (
                <span className="rounded bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-300" title="Token-2022 transferFeeConfig extension detected on mint account">
                  Transfer-Fee Ext
                </span>
              )}
              {analyze.authorities.hasPermanentDelegateExtension && (
                <span className="rounded bg-sky-500/15 px-2 py-0.5 font-semibold text-sky-300" title="Token-2022 permanentDelegate extension detected on mint account (standard on regulated RWAs)">
                  Permanent-Delegate Ext
                </span>
              )}
            </div>
          </div>
        )}
      </section>

      {loading && !analyze ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (<div key={i} className="card p-4"><div className="skeleton h-4 w-24" /><div className="skeleton mt-3 h-8 w-32" /></div>))}
        </div>
      ) : analyze ? (
        <>
          {/* Exit Reality Intelligence Hero Synthesis */}
          <section id="overview" className="card mb-6 border-emerald-500/35 bg-gradient-to-br from-[#0e1b29] via-[#0b1320] to-[#08121a] p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-400">
                  Exit Reality Intelligence — Paper FDV vs. Realizable Solana Liquidity
                </p>
                <h2 className="mt-0.5 text-lg font-black text-slate-100 sm:text-xl">
                  ${symbol} liquidity &amp; fragility diagnosis (live)
                </h2>
              </div>
              {fragility && fragility.dispersionLabel !== "unavailable" && (
                <span className={`rounded-full border px-3 py-1 text-xs font-bold ${
                  fragility.dispersionLabel === "single-pool dominant"
                    ? "border-red-500/50 bg-red-500/15 text-red-300"
                    : fragility.dispersionLabel === "concentrated"
                    ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                    : "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                }`}>
                  {fragility.dispersionLabel} · HHI {fragility.poolHhi?.toLocaleString() ?? "—"}
                </span>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-700/70 bg-slate-950/60 p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Paper-to-Exit Multiple (≤5%)</p>
                <p className="mt-1 text-2xl font-black tabular-nums text-emerald-300">
                  {exitIntel?.paperToExitMultiple != null
                    ? `${exitIntel.paperToExitIsUpperBound ? "≤ " : ""}${Math.round(exitIntel.paperToExitMultiple).toLocaleString()}×`
                    : exitLoading
                    ? <span className="text-base font-semibold text-slate-400">Quoting…</span>
                    : "—"}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {exitIntel?.exitCapacity5PctUsd != null && exitIntel.exitableFdvPct5 != null
                    ? `Only ${exitIntel.paperToExitIsUpperBound ? "≥ " : ""}${exitIntel.exitableFdvPct5.toFixed(2)}% of FDV (${exitIntel.paperToExitIsUpperBound ? "≥ " : ""}${fmtUsdFull(exitIntel.exitCapacity5PctUsd)}) exits ≤5%`
                    : exitLoading
                    ? "Running live Jupiter v2 probes"
                    : exitError
                    ? "Jupiter route unavailable"
                    : "FDV ÷ live ≤5% exit capacity"}
                </p>
              </div>
              <div className="rounded-xl border border-slate-700/70 bg-slate-950/60 p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Multi-Pool Tracked Depth</p>
                <p className="mt-1 text-2xl font-black tabular-nums text-sky-300">
                  {fragility && fragility.totalTrackedReserveUsd > 0 ? fmtUsdFull(fragility.totalTrackedReserveUsd) : "—"}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {fragility && fragility.poolCount > 0
                    ? `${fragility.poolCount} pools across ${fragility.dexCount} DEXes · top pool ${fragility.topPoolSharePct != null ? fmtPct(fragility.topPoolSharePct, 1) : "—"}`
                    : "CoinGecko tracked pools"}
                </p>
              </div>
              <div className="rounded-xl border border-slate-700/70 bg-slate-950/60 p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  {exitIntel?.routingAt50k && exitIntel.routingAt50k.depthMultiplier == null
                    ? `Routed Shortfall (${fmtUsdFull(exitIntel.routingAt50k.sizeUsd).replace(".00", "")})`
                    : `Routing Advantage (${exitIntel?.routingAt50k ? fmtUsdFull(exitIntel.routingAt50k.sizeUsd).replace(".00", "") : "$50K"})`}
                </p>
                <p className={`mt-1 text-2xl font-black tabular-nums ${
                  exitIntel?.routingAt50k && exitIntel.routingAt50k.depthMultiplier == null
                    ? shortfallClass(exitIntel.routingAt50k.routedShortfallPct)
                    : "text-slate-100"
                }`}>
                  {exitIntel?.routingAt50k?.depthMultiplier != null
                    ? `${exitIntel.routingAt50k.depthMultiplier.toFixed(1)}×`
                    : exitIntel?.routingAt50k != null
                    ? fmtShortfall(exitIntel.routingAt50k.routedShortfallPct)
                    : exitLoading
                    ? <span className="text-base font-semibold text-slate-400">Quoting…</span>
                    : exit?.unquotableSizes?.some((u) => u.sizeUsd === 50000)
                    ? <span className="text-base font-bold text-amber-300">Exceeds LP</span>
                    : "—"}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {exitIntel?.routingAt50k?.usdcDeltaVsPoolOnly != null
                    ? `${exitIntel.routingAt50k.usdcDeltaVsPoolOnly >= 0 ? "+" : ""}${fmtUsd(exitIntel.routingAt50k.usdcDeltaVsPoolOnly, 0)} vs single-pool x·y=k${exit?.unquotableSizes?.some((u) => u.sizeUsd === 50000) ? " ($50K unquotable)" : ""}`
                    : exit?.unquotableSizes?.some((u) => u.sizeUsd === 50000)
                    ? "$50K sell exceeds pool liquidity (no Jupiter route)"
                    : "Routed Jupiter v2 vs top-pool model"}
                </p>
              </div>
              <div className="rounded-xl border border-slate-700/70 bg-slate-950/60 p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  {fragility?.topPoolPullStress.effectivelyUnlocked ? "Unlocked Top-Pool Exposure" : "Top-Pool Locked Share"}
                </p>
                <p className={`mt-1 text-2xl font-black tabular-nums ${
                  fragility?.topPoolPullStress.effectivelyUnlocked
                    ? "text-red-400"
                    : lockedPct != null && lockedPct >= 50
                    ? "text-emerald-300"
                    : "text-slate-100"
                }`}>
                  {fragility?.topPoolPullStress.effectivelyUnlocked && fragility.topPoolPullStress.pctTrackedLiquidityLost != null
                    ? fmtPct(fragility.topPoolPullStress.pctTrackedLiquidityLost, 1)
                    : lockedPct != null
                    ? fmtPct(lockedPct, 2)
                    : "—"}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {fragility?.topPoolPullStress.effectivelyUnlocked
                    ? `If unlocked top pool pulls, ${fmtUsdFull(fragility.topPoolPullStress.remainingTrackedReserveUsd)} remains across other pools`
                    : lockedPct != null
                    ? "Raw CoinGecko locked_liquidity_percentage"
                    : "Not reported by CoinGecko for this pool"}
                </p>
              </div>
            </div>
          </section>

          {/* KPI cards */}
          <section className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Price (USD)</p>
              <p className="mt-1 text-2xl font-black tabular-nums">{fmtPrice(analyze.token.priceUsd)}</p>
              <p className={`text-sm ${((analyze.token.priceChange24hPct ?? 0) >= 0) ? "text-emerald-400" : "text-red-400"}`}>
                24h: {analyze.token.priceChange24hPct != null ? fmtPct(analyze.token.priceChange24hPct) : "—"}
              </p>
            </div>
            <div className="card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">FDV / Market cap</p>
              <p className="mt-1 text-2xl font-black">{fmtUsdFull(analyze.token.fdvUsd)}</p>
              <p className="text-sm text-slate-400">Market cap {fmtUsdFull(analyze.token.marketCapUsd)}</p>
            </div>
            <div className="card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">24h volume (USD)</p>
              <p className="mt-1 text-2xl font-black">{fmtUsdFull(analyze.token.volume24hUsd)}</p>
              <p className="text-sm text-slate-400">Across all pools (CoinGecko)</p>
            </div>
            <div className="card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Top pool — {topPool?.name ?? "—"}</p>
              <p className="mt-1 text-2xl font-black">{fmtUsdFull(topPool?.reserveUsd ?? null)}</p>
              <p className="text-sm text-slate-400">{topPool?.dex ? `${topPool.dex} · ` : ""}24h vol {fmtUsdFull(topPool?.volume24hUsd ?? null)}</p>
            </div>
            <div className="card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Locked liquidity</p>
              <p className={`mt-1 text-2xl font-black ${lockedPct != null && lockedPct < 1 ? "text-red-400" : ""}`}>
                {lockedPct != null ? fmtPct(lockedPct, lockedPct > 0 && lockedPct < 0.01 ? 4 : 2) : "—"}
              </p>
              <p className="text-sm text-slate-400">
                {lockedPct != null && lockedPct < 1 ? "⚠ Effectively unlocked — LP can be pulled. Flag, not a verdict." : "Share of pool liquidity locked/burned (CoinGecko)."}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">Raw value as returned by CoinGecko (field <span className="mono">locked_liquidity_percentage</span>, updated daily; docs do not state the unit explicitly — shown un-rescaled as %).</p>
            </div>
            <div className="card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Pool age · 24h trades</p>
              <p className="mt-1 text-2xl font-black">{poolAgeDays(topPool?.poolCreatedAt ?? null)}</p>
              <p className="text-sm text-slate-400">
                Created {topPool?.poolCreatedAt ? fmtDateTime(topPool.poolCreatedAt) : "—"} · {buys + sells > 0 ? `${(buys + sells).toLocaleString()} txns (buy ${buys.toLocaleString()} / sell ${sells.toLocaleString()})` : "—"}
              </p>
            </div>
          </section>

          {/* Exit simulation */}
          <section id="exit-sim" className="card mb-6 p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-bold">Exit simulation — sell ${symbol} → USDC</h2>
              <span className="text-xs text-slate-400">Jupiter Swap API v2, quote-only (no wallet, no signing, no transaction)</span>
            </div>
            <p className="mb-3 text-xs text-slate-400">
              These are <b className="text-slate-200">quotes, not executed transactions</b>. Estimated execution shortfall = (USD sold − USDC received) / USD sold, against the CoinGecko spot reference price at fetch time ({exit ? fmtPrice(exit.priceUsd) : fmtPrice(analyze.token.priceUsd)}). Positive = cost; negative = price improvement.
            </p>
            {exit ? (
              <>
                <p className="mb-1 text-[11px] text-slate-500 sm:hidden">Swipe horizontally to see all columns →</p>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Exit simulation table; scroll horizontally on narrow screens">
                  <table className="w-full min-w-[760px] text-right text-sm tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-700 text-right text-xs uppercase tracking-wide text-slate-400">
                        <th className="py-2 pr-2">Sell size</th><th className="py-2 pr-2">Tokens sold</th>
                        <th className="py-2 pr-2">You receive (net)</th><th className="py-2 pr-2">Est. execution shortfall (+ = cost)</th>
                        <th className="py-2 pr-2">Jupiter fee*</th><th className="py-2 pr-2">Effective price</th>
                        <th className="py-2 pr-2">Jupiter impact†</th><th className="py-2">Pool-only model‡</th>
                      </tr>
                    </thead>
                    <tbody>
                      {exit.rows.map((r) => (
                        <tr key={r.sizeUsd} className="border-b border-slate-800">
                          <td className="whitespace-nowrap py-2.5 pr-2 font-bold">{fmtUsd(r.sizeUsd, 0)}</td>
                          <td className="whitespace-nowrap py-2.5 pr-2 mono text-xs">{fmtNum(r.tokensSold, 2)}</td>
                          <td className="whitespace-nowrap py-2.5 pr-2 font-bold text-emerald-300">{fmtUsd(r.outUsd)}</td>
                          <td className={`whitespace-nowrap py-2.5 pr-2 font-bold ${shortfallClass(r.executionShortfallPct)}`}>
                            {fmtShortfall(r.executionShortfallPct)} <span className="text-xs font-normal text-slate-400">({shortfallLabel(r.executionShortfallPct)})</span>
                          </td>
                          <td className="whitespace-nowrap py-2.5 pr-2">{r.feeBps} bps · {fmtUsd(r.feeUsd)}</td>
                          <td className="whitespace-nowrap py-2.5 pr-2">{fmtPrice(r.effectivePriceUsd)}</td>
                          <td className="whitespace-nowrap py-2.5 pr-2 text-slate-400">{r.jupiterPriceImpactPct != null ? fmtPct(r.jupiterPriceImpactPct, 4) : "—"}</td>
                          <td className="whitespace-nowrap py-2.5 text-slate-400">{r.poolOnly ? `${fmtUsd(r.poolOnly.outUsd)} (${fmtPct(r.poolOnly.impactPct)})` : "n/a"}</td>
                        </tr>
                      ))}
                      {(exit.unquotableSizes ?? []).map((u) => (
                        <tr key={`unq-${u.sizeUsd}`} className="border-b border-slate-800/80 text-slate-400">
                          <td className="whitespace-nowrap py-2.5 pr-2 font-bold text-slate-300">{fmtUsd(u.sizeUsd, 0)}</td>
                          <td colSpan={7} className="py-2.5 text-left text-xs text-amber-300">
                            No Jupiter route at {fmtUsd(u.sizeUsd, 0)} — exceeds available exit liquidity ({u.reason})
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-xs text-slate-500">
                  * Jupiter fee is already included in the quoted amount received (informational only; net proceeds = USDC received).
                  † Jupiter&apos;s own priceImpactPct understates true cost; estimated shortfall includes fee + routing.
                  ‡ Pool-only column is a single-pool x·y=k model estimate, not a quote.
                  Routers: {exit.rows.map((r) => `${fmtUsd(r.sizeUsd, 0)}: ${r.router ?? "—"}`).join(" · ")}.
                </p>

                {/* Interactive Exit Liquidity Curve + Unified Position Stress Slider & Exact Live Quote */}
                <ExitCurveChart
                  symbol={symbol}
                  probes={exit.probes}
                  topPoolReserveUsd={exit.topPoolReserveUsd}
                  customSize={customSize}
                  onCustomSizeChange={(val) => {
                    customTouched.current = true;
                    setCustomSize(val);
                  }}
                  onQuoteSize={(sz) => {
                    customTouched.current = true;
                    setCustomSize(String(sz));
                  }}
                  customRow={customRow}
                  customLoading={customLoading}
                  customError={customError}
                />

                {/* Exit ladder */}
                <div className="mt-5">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Exit ladder — max you can sell at a given shortfall (bounded live quotes; bracketed estimates verified by a live quote)</p>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {exit.ladder.map((l) => (
                      <div key={l.thresholdPct} className="rounded-xl bg-slate-800/60 p-4">
                        <p className="text-xs text-slate-400">≤ {l.thresholdPct}% est. execution shortfall</p>
                        <p className="mt-1 text-xl font-black">{l.sizeUsd != null ? (l.kind === "capped" ? `≥ ${fmtUsd(l.sizeUsd, 0)}` : fmtUsd(l.sizeUsd, 0)) : "—"}</p>
                        <p className="text-xs text-slate-500">{ladderKindLabel(l)}</p>
                        <p className="mt-1 text-[11px] text-slate-500">Max probed: {fmtUsd(l.maxTestedUsd, 0)} · {l.probesUsed} probes</p>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-slate-500">Method: live Jupiter quotes at probe sizes (up to {fmtUsd(exit.maxTestedUsd, 0)}); bracketed thresholds get one verification quote at the estimated size. “At least” entries are capped — the largest tested size still fit, so the true maximum is unknown, not the number shown.</p>
                </div>
              </>
            ) : exitError ? (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
                <p className="text-sm font-semibold text-amber-300">Jupiter exit quotes unavailable for ${symbol}</p>
                <p className="mt-1 text-xs text-slate-300">{exitError}</p>
                <p className="mt-1 text-xs text-slate-400">CoinGecko pool depth, OHLCV, trades, and Solana RPC checks above remain live and unaffected.</p>
                <button className="btn !min-h-9 !px-3 !py-1 mt-3 text-xs" onClick={() => loadExitOnly(mint)}>Retry Jupiter quotes</button>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-sky-300">Quoting live Jupiter v2 exit curve &amp; ladder probes for ${symbol}…</p>
                <div className="skeleton h-32 w-full" />
              </div>
            )}
          </section>

          {/* Multi-Pool Venue Fragility & Liquidity Forensics (directly after Exit Sim, matching jump-nav) */}
          <section id="fragility" className="mb-6 grid gap-4 lg:grid-cols-2">
            <div className="card p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-bold">Multi-pool fragility &amp; market regime</h2>
                {fragility && fragility.volumeToReserveRatio != null && (
                  <span className="text-xs text-slate-400 tabular-nums">
                    24h Vol/LP turnover: <b className="text-slate-200">{fragility.volumeToReserveRatio.toFixed(2)}×</b>
                  </span>
                )}
              </div>
              {topPool ? (
                <>
                  {/* Stacked DEX Venue Share Bar */}
                  {fragility && fragility.dexBreakdown.length > 0 && (
                    <div className="mb-4">
                      <p className="mb-1.5 text-xs text-slate-400">
                        Tracked reserve by DEX ({fragility.poolCount} pools · total {fmtUsdFull(fragility.totalTrackedReserveUsd)})
                      </p>
                      <div className="flex h-3.5 overflow-hidden rounded-full bg-slate-800">
                        {fragility.dexBreakdown.map((d, i) => (
                          <div
                            key={d.dex}
                            style={{ width: `${Math.max(2, d.sharePct)}%`, backgroundColor: DEX_COLORS[i % DEX_COLORS.length] }}
                            title={`${d.dex}: ${fmtUsdFull(d.reserveUsd)} (${fmtPct(d.sharePct, 1)})`}
                          />
                        ))}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-300 tabular-nums">
                        {fragility.dexBreakdown.slice(0, 5).map((d, i) => (
                          <span key={d.dex} className="inline-flex items-center gap-1">
                            <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: DEX_COLORS[i % DEX_COLORS.length] }} />
                            <b>{d.dex}</b> {fmtPct(d.sharePct, 1)} ({fmtUsdFull(d.reserveUsd)})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Top tracked pools mini-table */}
                  {analyze.pools.length > 1 && (
                    <div className="mb-4 overflow-x-auto">
                      <table className="w-full text-xs tabular-nums">
                        <thead>
                          <tr className="border-b border-slate-700 text-left text-[10px] uppercase text-slate-400">
                            <th className="py-1.5 pr-2">Pool</th>
                            <th className="py-1.5 pr-2">DEX</th>
                            <th className="py-1.5 pr-2 text-right">Reserve</th>
                            <th className="py-1.5 pr-2 text-right">Share</th>
                            <th className="py-1.5 text-right">24h Vol</th>
                          </tr>
                        </thead>
                        <tbody>
                          {analyze.pools.slice(0, 6).map((p) => {
                            const share = fragility && fragility.totalTrackedReserveUsd > 0 && p.reserveUsd != null
                              ? (p.reserveUsd / fragility.totalTrackedReserveUsd) * 100
                              : null;
                            return (
                              <tr key={p.id} className="border-b border-slate-800/80">
                                <td className="py-1.5 pr-2 font-semibold text-slate-200">{p.name}</td>
                                <td className="py-1.5 pr-2 text-slate-400">{p.dex ?? "—"}</td>
                                <td className="py-1.5 pr-2 text-right">{fmtUsdFull(p.reserveUsd)}</td>
                                <td className="py-1.5 pr-2 text-right text-slate-300">{share != null ? fmtPct(share, 1) : "—"}</td>
                                <td className="py-1.5 text-right text-slate-400">{fmtUsdFull(p.volume24hUsd)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {buyShare != null && (
                    <div className="mt-3">
                      <p className="mb-1 text-xs text-slate-400">Top-pool 24h buy / sell balance: {fmtPct(buyShare, 1)} buys</p>
                      <div className="flex h-3 overflow-hidden rounded">
                        <div className="bg-emerald-500" style={{ width: `${buyShare}%` }} />
                        <div className="bg-red-500" style={{ width: `${100 - buyShare}%` }} />
                      </div>
                      <p className="mt-1 text-xs text-slate-500">{buys.toLocaleString()} buys vs {sells.toLocaleString()} sells in 24h — {buyShare > 55 ? "buy-dominant" : buyShare < 45 ? "sell-dominant — exit pressure" : "roughly balanced"}.</p>
                    </div>
                  )}

                  <OhlcvChart
                    ohlcv24h={topPool.ohlcv24h}
                    ohlcv7d={topPool.ohlcv7d ?? topPool.ohlcv24h}
                    regime={regime}
                  />
                </>
              ) : <p className="text-sm text-slate-400">No pool data returned by CoinGecko for this token.</p>}
            </div>

            <div className="card p-4 sm:p-5">
              <h2 className="mb-3 text-lg font-bold">Recent trades — top pool</h2>
              {topPool && topPool.trades.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm tabular-nums">
                    <thead><tr className="border-b border-slate-700 text-left text-xs uppercase text-slate-400"><th className="py-1.5 pr-2">Time</th><th className="py-1.5 pr-2">Side</th><th className="py-1.5 pr-2">USD</th><th className="py-1.5">Tx</th></tr></thead>
                    <tbody>
                      {topPool.trades.map((t, i) => (
                        <tr key={`${t.txHash ?? "no-tx"}-${i}`} className="border-b border-slate-800">
                          <td className="py-1.5 pr-2 text-slate-300">{t.blockTimestamp ? fmtTime(t.blockTimestamp) : "—"}</td>
                          <td className={`py-1.5 pr-2 font-bold ${t.kind === "buy" ? "text-emerald-400" : t.kind === "sell" ? "text-red-400" : "text-slate-300"}`}>{t.kind}</td>
                          <td className="py-1.5 pr-2">{t.volumeUsd != null ? fmtUsd(t.volumeUsd) : "—"}</td>
                          <td className="py-1.5"><a className="mono text-xs text-sky-400 underline" href={`https://solscan.io/tx/${t.txHash}`} target="_blank" rel="noreferrer">{t.txHash ? truncMint(t.txHash) : "—"}</a></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="text-sm text-slate-400">No recent trades returned by CoinGecko for this pool.</p>}
              <p className="mt-3 text-xs text-slate-500">Live swaps from CoinGecko Onchain API ({topPool?.name ?? "top pool"}). Full multi-pool reserve distribution is shown beside this table.</p>
            </div>
          </section>

          {/* Cross-token comparison */}
          <section id="compare" className="card mb-6 p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-bold">Cross-token comparison — same USD sizes, live quotes</h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={compareLoading}
                  className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                  onClick={() => {
                    const rwaList = SOLANA_RWA_TOKENS.slice(0, 3).map((t) => t.mint).join(", ");
                    setCompareMints(rwaList);
                    loadCompareMints(rwaList);
                  }}
                >
                  Compare xStocks RWAs (SPYx / NVDAx / TSLAx) →
                </button>
                {!KNOWN_TOKENS.some((k) => k.mint === mint) && analyze && (
                  <button
                    type="button"
                    disabled={compareLoading}
                    className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                    onClick={() => {
                      const customList = `${mint}, ${KNOWN_TOKENS[1].mint}, ${KNOWN_TOKENS[2].mint}`;
                      setCompareMints(customList);
                      loadCompareMints(customList);
                    }}
                  >
                    Compare ${symbol} vs BONK &amp; JUP →
                  </button>
                )}
                <span className="text-xs text-slate-400">STONK vs BONK vs JUP by default; any 2–5 mints</span>
              </div>
            </div>
            <p className="mb-2 text-[11px] font-semibold text-slate-400">Data by <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> · quotes by Jupiter Swap API v2</p>
            <div className="flex flex-wrap gap-2">
              <input
                className="input min-w-0 flex-1 font-mono text-xs"
                value={compareMints}
                onChange={(e) => setCompareMints(e.target.value)}
                placeholder="mint, mint, mint"
                aria-label="Mint addresses to compare"
              />
              <button className="btn btn-primary" onClick={loadCompare} disabled={compareLoading}>{compareLoading ? "Comparing live… (~20s)" : "Compare tokens"}</button>
            </div>
            {compareError && <p className="mt-2 text-sm text-red-300">{compareError}</p>}
            {compare && (
              <div className="mt-4">
                <p className="mb-1 text-[11px] text-slate-500 sm:hidden">Swipe horizontally to see all sizes →</p>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Cross-token comparison table; scroll horizontally on narrow screens">
                  <table className="w-full min-w-[640px] text-sm tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-700 text-left text-xs uppercase tracking-wide text-slate-400">
                        <th className="py-2 pr-2">Token</th><th className="py-2 pr-2 text-right">Price</th><th className="py-2 pr-2 text-right">FDV</th><th className="py-2 pr-2 text-right">Top-pool reserve</th>
                        {compare.sizes.map((s) => (<th key={s} className="py-2 pr-2 text-right">{fmtUsd(s, 0)} shortfall</th>))}
                      </tr>
                    </thead>
                    <tbody>
                      {compare.tokens.map((t) => (
                        <tr key={t.mint} className="border-b border-slate-800">
                          <td className="py-2 pr-2 font-bold">${t.symbol}</td>
                          <td className="py-2 pr-2 text-right">{fmtPrice(t.priceUsd)}</td>
                          <td className="py-2 pr-2 text-right">{fmtUsdFull(t.fdvUsd)}</td>
                          <td className="py-2 pr-2 text-right">{fmtUsdFull(t.topPoolReserveUsd)}</td>
                          {compare.sizes.map((s) => {
                            const row = t.rows.find((r) => r.sizeUsd === s);
                            const cheapest = t.cheapestAt.find((c) => c.sizeUsd === s)?.isCheapest;
                            return (
                              <td key={s} className={`py-2 pr-2 text-right font-bold ${shortfallClass(row?.executionShortfallPct)}`}>
                                {row ? `${fmtShortfall(row.executionShortfallPct)}${row.executionShortfallPct < 0 ? " (improvement)" : row.executionShortfallPct === 0 ? " (neutral)" : ""}` : "—"}{cheapest ? " ★ cheapest" : ""}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {compareChart && (
                  <div className="mt-4">
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Shortfall curves — higher = more expensive to exit</p>
                    <svg viewBox={`0 0 ${compareChart.W} ${compareChart.H}`} className="w-full max-w-2xl" role="img" aria-label="Shortfall curves per token">
                      {compareChart.sizes.map((s, i) => (
                        <text key={s} x={compareChart.x(i)} y={compareChart.H - 6} fill="#94a3b8" fontSize="10" textAnchor={i === 0 ? "start" : i === compareChart.sizes.length - 1 ? "end" : "middle"}>{fmtUsd(s, 0)}</text>
                      ))}
                      {compareChart.lines.map((l) => (
                        <g key={l.symbol}>
                          <path d={l.d} fill="none" stroke={l.color} strokeWidth="2" />
                          {l.points.map((p, i) => (<circle key={i} cx={p.x} cy={p.y} r="4" fill={l.color} />))}
                        </g>
                      ))}
                    </svg>
                    <p className="mt-1 text-xs text-slate-500">{compareChart.lines.map((l) => (<span key={l.symbol} className="mr-3"><span style={{ color: l.color }}>●</span> {l.symbol}</span>))} · Y axis: estimated execution shortfall, 0 to {fmtPct(compareChart.maxS, 1)} (negative values are plotted at the zero baseline; the table shows the exact signed value).</p>
                  </div>
                )}
                <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-slate-300">
                  {compare.insights.map((ins, i) => (<li key={i}>{ins}</li>))}
                </ul>
                {compare.failed.length > 0 && (
                  <p className="mt-2 text-sm text-amber-300">Could not compare: {compare.failed.map((f) => `${truncMint(f.mint)} — ${f.error}`).join("; ")} (no rows fabricated).</p>
                )}
                <p className="mt-2 text-xs text-slate-500">Fetched {fmtDateTime(compare.fetchedAt)} · {compare.source}</p>
              </div>
            )}
          </section>

          {/* Wallet exit analysis */}
          <section id="wallet" className="card mb-6 p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-bold">Public wallet exit analysis — read-only</h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                  disabled={walletLoading}
                  onClick={() => {
                    setWalletInput(SAMPLE_WALLET_ADDRESS);
                    loadWalletAddress(SAMPLE_WALLET_ADDRESS);
                  }}
                >
                  Try sample multi-token wallet →
                </button>
                <span className="text-xs text-slate-400">No signing, no wallet connection, no private key — ever</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                className="input min-w-0 flex-1 font-mono text-xs"
                value={walletInput}
                onChange={(e) => setWalletInput(e.target.value)}
                placeholder="Paste a public Solana wallet address…"
                aria-label="Public wallet address"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
              />
              <button className="btn btn-primary" onClick={loadWallet} disabled={walletLoading}>{walletLoading ? "Reading holdings… (~30s)" : "Analyze wallet"}</button>
            </div>
            {walletError && <p className="mt-2 text-sm text-red-300">{walletError}</p>}
            {wallet && (
              <div className="mt-4">
                <p className="text-xs text-slate-500 sm:hidden">Swipe horizontally to see all holdings →</p>
                <p className="text-sm">
                  Total valued <b>{fmtUsd(wallet.totals.totalValueUsd)}</b> across {wallet.totals.holdingCount} priced holding(s)
                  ({wallet.totals.discoveredCount} discovered; {wallet.coverage.pricingOmittedCount} beyond pricing bound)
                  {wallet.totals.existingStablecoinUsd > 0 && <> · existing USDC <b>{fmtUsdAdaptive(wallet.totals.existingStablecoinUsd)}</b></>}
                  {wallet.totals.simulatedProceedsUsd > 0 && <> · simulated sale proceeds <b>{fmtUsd(wallet.totals.simulatedProceedsUsd)}</b></>}
                  {" "}· realizable total <b className="text-emerald-300">{fmtUsd(wallet.totals.totalProceedsUsd)}</b>
                  {wallet.totals.totalShortfallPct != null && <> · shortfall on covered value <b>{fmtUsd(wallet.totals.coveredValueUsd)}</b> <b className={shortfallClass(wallet.totals.totalShortfallPct)}>{fmtShortfall(wallet.totals.totalShortfallPct)}</b></>}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Market quote coverage: {wallet.totals.quotedCount}/{wallet.totals.holdingCount - wallet.coverage.stablecoinCount} market holding(s)
                  {wallet.coverage.quoteCoveragePctOfMarketValue != null ? ` (${fmtPct(wallet.coverage.quoteCoveragePctOfMarketValue, 3)} of priced market value)` : ""}
                  {" "}· scan {wallet.coverage.accountsScanned} token account(s), {wallet.coverage.mintsFound} mint(s)
                  {wallet.coverage.nativeSolIncluded === false ? " · native SOL excluded" : ""}
                  {wallet.coverage.scanTruncated ? " · RPC scan cap reached" : ""}.
                </p>
                {wallet.holdings.length > 0 && (() => {
                  const primaryHoldings = wallet.holdings.filter(
                    (h) => h.route === "ok" || h.isStablecoin || (h.valueUsd != null && h.valueUsd >= 0.01)
                  );
                  const hiddenCount = wallet.holdings.length - primaryHoldings.length;
                  const visibleHoldings = showAllWalletHoldings || primaryHoldings.length === 0 ? wallet.holdings : primaryHoldings;
                  return (
                    <>
                      <div className="mt-3 overflow-x-auto" tabIndex={0} role="region" aria-label="Wallet holdings table; scroll horizontally on narrow screens">
                        <table className="w-full min-w-[720px] text-sm tabular-nums">
                          <thead>
                            <tr className="border-b border-slate-700 text-left text-xs uppercase tracking-wide text-slate-400">
                              <th className="py-2 pr-2">Token</th><th className="py-2 pr-2 text-right">Balance</th><th className="py-2 pr-2 text-right">Value</th><th className="py-2 pr-2 text-right">Quoted receive (sell all)</th><th className="py-2 pr-2 text-right">Shortfall</th><th className="py-2">Status / route</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleHoldings.map((h) => (
                              <tr key={h.mint} className="border-b border-slate-800">
                                <td className="py-2 pr-2 font-bold">
                                  ${h.symbol}
                                  <span className="mono block text-[10px] font-normal text-slate-500">{truncMint(h.mint)}</span>
                                </td>
                                <td className="whitespace-nowrap py-2 pr-2 text-right mono text-xs">{h.isStablecoin ? h.balanceUi.toLocaleString("en-US", { maximumSignificantDigits: 6 }) : fmtNum(h.balanceUi, 2)}</td>
                                <td className="whitespace-nowrap py-2 pr-2 text-right">{h.isStablecoin ? fmtUsdAdaptive(h.valueUsd) : h.valueUsd != null ? fmtUsd(h.valueUsd) : "—"}</td>
                                <td className="whitespace-nowrap py-2 pr-2 text-right font-bold text-emerald-300">{h.isStablecoin ? fmtUsdAdaptive(h.outUsd) : h.outUsd != null ? fmtUsd(h.outUsd) : "—"}</td>
                                <td className={`whitespace-nowrap py-2 pr-2 text-right font-bold ${shortfallClass(h.executionShortfallPct)}`}>{h.executionShortfallPct != null ? fmtShortfall(h.executionShortfallPct) : "—"}</td>
                                <td className="py-2 text-xs">
                                  <span className="font-semibold">{walletRouteLabel(h)}</span>
                                  {h.router ? ` · ${h.router}` : ""}
                                  {h.note ? <span className="block text-slate-500">{h.note}</span> : null}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {hiddenCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowAllWalletHoldings((v) => !v)}
                          className="mt-2 rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-white"
                        >
                          {showAllWalletHoldings
                            ? `Hide ${hiddenCount} unpriced / dust / unquoted holding(s)`
                            : `Show ${hiddenCount} unpriced / dust / unquoted holding(s) (transparent full scan)`}
                        </button>
                      )}
                    </>
                  );
                })()}
                {wallet.issues.length > 0 && (
                  <div className="mt-3">
                    <p className="text-sm font-bold text-amber-300">Partial coverage — disclosed issues (never counted as zero):</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-300">
                      {wallet.issues.map((u, i) => (<li key={`${u.mint}-${u.kind}-${i}`}><span className="mono text-xs">{truncMint(u.mint)}</span>{u.symbol ? ` (${u.symbol})` : ""}: {u.reason}{u.retryable ? " — retryable" : ""}</li>))}
                    </ul>
                  </div>
                )}
                <p className="mt-3 text-xs text-slate-500">{wallet.note} · Fetched {fmtDateTime(wallet.fetchedAt)} · {wallet.source}</p>
              </div>
            )}
          </section>

          {/* Holder concentration, Whale Dump Stress, 7d Holder Growth & Top Traders */}
          <section id="concentration" className="card mb-6 p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-bold">
                  Holder concentration &amp; whale stress — ${symbol}{" "}
                  {concentration ? `(${concentration.sourceKind === "coingecko-top-holders" ? "CoinGecko Analyst" : concentration.sourceKind === "solana-rpc-token-accounts" ? "Solana RPC" : "unavailable"})` : ""}
                </h2>
                {concentration?.tokenMeta?.holderCount != null && (
                  <p className="text-xs text-slate-400 tabular-nums">
                    Total holders: <b className="text-slate-200">{concentration.tokenMeta.holderCount.toLocaleString()}</b>
                    {concentration.tokenMeta.gtScore != null && (
                      <> · CoinGecko GT Score: <b className="text-emerald-300">{concentration.tokenMeta.gtScore.toFixed(1)}/100</b></>
                    )}
                    {concentration.lpAccountCount ? <> · {concentration.lpAccountCount} LP-tagged wallet(s) in top {concentration.accounts.length}</> : null}
                  </p>
                )}
              </div>
              {concentration?.topTraders?.available && concentration.topTraders.traders.length > 0 && (
                <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-950/70 p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setConcTab("holders")}
                    className={`rounded-md px-2.5 py-1 transition ${concTab === "holders" ? "bg-emerald-500 text-emerald-950 font-bold" : "text-slate-300 hover:text-white"}`}
                  >
                    Top Holders ({concentration.accounts.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setConcTab("traders")}
                    className={`rounded-md px-2.5 py-1 transition ${concTab === "traders" ? "bg-sky-400 text-slate-950 font-bold" : "text-slate-300 hover:text-white"}`}
                  >
                    Top Traders ({concentration.topTraders.traders.length})
                  </button>
                </div>
              )}
            </div>

            {concLoading && <p className="text-sm text-slate-400">Loading CoinGecko holder concentration &amp; smart-money analytics…</p>}
            {concentration ? (
              <>
                {/* Whale Dump Stress Banner (CoinGecko Analyst #1 non-LP-labeled address vs Jupiter <=5% exit capacity) */}
                {whaleOverhang && (() => {
                  const highRisk = !whaleOverhang.isUpperBound && whaleOverhang.multiple >= 5;
                  const toneBorder = highRisk
                    ? "border-amber-500/45 bg-amber-500/10"
                    : whaleOverhang.isUpperBound
                    ? "border-sky-500/35 bg-sky-500/10"
                    : "border-emerald-500/35 bg-emerald-500/10";
                  const toneTitle = highRisk
                    ? "text-amber-300"
                    : whaleOverhang.isUpperBound
                    ? "text-sky-300"
                    : "text-emerald-300";
                  return (
                    <div className={`mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 ${toneBorder}`}>
                      <div className="min-w-0">
                        <p className={`text-[11px] font-bold uppercase tracking-wide ${toneTitle}`}>
                          Whale Exit Stress Test (CoinGecko Top Holder × Jupiter ≤5% Capacity)
                        </p>
                        <p className="mt-0.5 text-sm text-slate-100 tabular-nums">
                          #1 non-LP-labeled address (<span className="mono text-xs text-sky-300">{truncMint(whaleOverhang.whale.address)}</span>,{" "}
                          <b>{fmtUsdFull(whaleOverhang.whale.valueUsd)}</b> / {whaleOverhang.whale.sharePctOfSupply != null ? fmtPct(whaleOverhang.whale.sharePctOfSupply) : "—"} supply) holds{" "}
                          <b className={toneTitle}>
                            {whaleOverhang.isUpperBound ? "≤ " : ""}{whaleOverhang.multiple.toFixed(1)}×
                          </b>{" "}
                          the entire ≤5% exit capacity ({whaleOverhang.isUpperBound ? "≥ " : ""}{fmtUsdFull(whaleOverhang.cap5)}).
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {whaleOverhang.isUpperBound ? "Upper bound — $200K probe cap reached, true overhang may be lower. " : ""}
                          Unlabeled addresses may include LP, CEX, or custodian vaults
                          {(concentration.lpAccountCount ?? 0) === 0 ? " (0 LP labels returned by CoinGecko for this token)." : "."}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => inspectWalletFromHolder(whaleOverhang.whale.address)}
                        className="btn !min-h-9 !px-3 !py-1.5 text-xs font-bold text-emerald-200 border-emerald-500/40 whitespace-nowrap"
                      >
                        Inspect whale wallet →
                      </button>
                    </div>
                  );
                })()}

                {/* 7-Day Holder Growth & Supply Distribution Strip (CoinGecko Analyst) */}
                {(concentration.holdersChart?.available || concentration.tokenMeta?.distribution) && (
                  <div className="mb-4 grid gap-3 lg:grid-cols-2">
                    {concentration.holdersChart?.available && concentration.holdersChart.points.length >= 2 && (() => {
                      const pts = concentration.holdersChart.points;
                      const minH = Math.min(...pts.map((p) => p.holders));
                      const maxH = Math.max(...pts.map((p) => p.holders));
                      const span = Math.max(1, maxH - minH);
                      const W = 320, H = 64, padL = 44, padR = 8, padY = 8;
                      const d = pts
                        .map((p, i) => {
                          const x = padL + (i / (pts.length - 1)) * (W - padL - padR);
                          const y = padY + (1 - (p.holders - minH) / span) * (H - padY * 2);
                          return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                        })
                        .join(" ");
                      const up = (concentration.holdersChart.deltaHolders ?? 0) >= 0;
                      const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
                      return (
                        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-300">7d Holder Growth (CoinGecko Analyst)</span>
                            <span className={`font-bold tabular-nums ${up ? "text-emerald-400" : "text-red-400"}`}>
                              {concentration.holdersChart.deltaHolders != null ? `${up ? "+" : ""}${concentration.holdersChart.deltaHolders.toLocaleString()}` : "—"}
                              {concentration.holdersChart.deltaPct != null ? ` (${up ? "+" : ""}${concentration.holdersChart.deltaPct.toFixed(2)}%)` : ""}
                            </span>
                          </div>
                          <svg viewBox={`0 0 ${W} ${H}`} className="mt-1.5 h-16 w-full" role="img" aria-label="7-day holder count chart">
                            <text x={padL - 5} y={padY + 4} fill="#64748b" fontSize="9" textAnchor="end">{fmtK(maxH)}</text>
                            <text x={padL - 5} y={H - padY + 2} fill="#64748b" fontSize="9" textAnchor="end">{fmtK(minH)}</text>
                            <line x1={padL} y1={padY} x2={W - padR} y2={padY} stroke="#1e293b" strokeDasharray="2 3" />
                            <line x1={padL} y1={H - padY} x2={W - padR} y2={H - padY} stroke="#1e293b" strokeDasharray="2 3" />
                            <path d={d} fill="none" stroke={up ? "#34d399" : "#f87171"} strokeWidth="2" strokeLinejoin="round" />
                          </svg>
                          <p className="text-[11px] text-slate-400 tabular-nums">
                            {concentration.holdersChart.startHolders?.toLocaleString()} → <b className="text-slate-200">{concentration.holdersChart.endHolders?.toLocaleString()}</b> holders over {concentration.holdersChart.days}d (zoomed Y-axis)
                          </p>
                        </div>
                      );
                    })()}
                    {concentration.tokenMeta?.distribution && (() => {
                      const dist = concentration.tokenMeta.distribution;
                      const segs = [
                        { label: "Top 10", pct: dist.top10Pct ?? 0, color: "#f59e0b" },
                        { label: "11–20", pct: dist.rank11To20Pct ?? 0, color: "#38bdf8" },
                        { label: "21–40", pct: dist.rank21To40Pct ?? 0, color: "#a78bfa" },
                        { label: "Rest", pct: dist.restPct ?? 0, color: "#10b981" },
                      ].filter((s) => s.pct > 0);
                      return (
                        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 flex flex-col justify-between">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-300">Supply Distribution Tiers (CoinGecko)</span>
                            <span className="text-[11px] text-slate-400">Top 40 vs. Long-Tail Holders</span>
                          </div>
                          <div className="my-3 flex h-4 overflow-hidden rounded-full bg-slate-800">
                            {segs.map((s) => (
                              <div key={s.label} style={{ width: `${Math.max(2, s.pct)}%`, backgroundColor: s.color }} title={`${s.label}: ${fmtPct(s.pct, 1)}`} />
                            ))}
                          </div>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-300 tabular-nums">
                            {segs.map((s) => (
                              <span key={s.label} className="inline-flex items-center gap-1">
                                <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
                                <b>{s.label}</b> {fmtPct(s.pct, 1)}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {concTab === "traders" && concentration.topTraders?.available ? (() => {
                  const spot = analyze.token.priceUsd;
                  const isPriceOutlier = (p: number | null) =>
                    p != null && spot != null && spot > 0 && (p > spot * 10 || p < spot * 0.1);
                  return (
                    <>
                      <p className="mb-1 text-[11px] text-slate-500 sm:hidden">Swipe horizontally to see all trader columns →</p>
                      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Top traders table from CoinGecko Beta">
                        <table className="w-full min-w-[760px] text-sm tabular-nums">
                          <thead>
                            <tr className="border-b border-slate-700 text-left text-xs uppercase text-slate-400">
                              <th className="py-1.5 pr-2">#</th>
                              <th className="py-1.5 pr-2">Trader wallet</th>
                              <th className="py-1.5 pr-2 text-right">Realized PnL*</th>
                              <th className="py-1.5 pr-2 text-right">Total Buy</th>
                              <th className="py-1.5 pr-2 text-right">Total Sell</th>
                              <th className="py-1.5 pr-2 text-right">Avg Buy / Sell†</th>
                              <th className="py-1.5 text-right">Wallet Exit</th>
                            </tr>
                          </thead>
                          <tbody>
                            {concentration.topTraders.traders.map((tr, i) => {
                              const zeroBuy = (tr.totalBuyUsd == null || tr.totalBuyUsd < 1) && (tr.totalSellUsd ?? 0) > 100;
                              const buyOutlier = isPriceOutlier(tr.avgBuyPriceUsd);
                              const sellOutlier = isPriceOutlier(tr.avgSellPriceUsd);
                              const buyText = buyOutlier ? "outlier" : tr.avgBuyPriceUsd != null && tr.avgBuyPriceUsd > 0 ? fmtPrice(tr.avgBuyPriceUsd) : "—";
                              const sellText = sellOutlier ? "outlier" : tr.avgSellPriceUsd != null && tr.avgSellPriceUsd > 0 ? fmtPrice(tr.avgSellPriceUsd) : "—";
                              return (
                                <tr key={`${tr.address}-${i}`} className="border-b border-slate-800">
                                  <td className="py-1.5 pr-2">{i + 1}</td>
                                  <td className="py-1.5 pr-2 mono text-xs">
                                    <a className="text-sky-400 underline" href={tr.explorerUrl || `https://solscan.io/account/${tr.address}`} target="_blank" rel="noreferrer">{truncMint(tr.address)}</a>
                                  </td>
                                  <td className="py-1.5 pr-2 text-right font-bold">
                                    {zeroBuy ? (
                                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300" title={`Raw CoinGecko realized PnL ${fmtUsdFull(tr.realizedPnlUsd)} with $0 tracked buys — likely transfer-in / airdrop / treasury sell, not trading profit.`}>
                                        transfer-in (0 buy)
                                      </span>
                                    ) : (
                                      <span className={(tr.realizedPnlUsd ?? 0) >= 0 ? "text-emerald-300" : "text-red-400"}>
                                        {tr.realizedPnlUsd != null ? `${tr.realizedPnlUsd >= 0 ? "+" : ""}${fmtUsdFull(tr.realizedPnlUsd)}` : "—"}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-1.5 pr-2 text-right text-slate-300">{fmtUsdFull(tr.totalBuyUsd)}</td>
                                  <td className="py-1.5 pr-2 text-right text-slate-300">{fmtUsdFull(tr.totalSellUsd)}</td>
                                  <td
                                    className="py-1.5 pr-2 text-right text-xs text-slate-400"
                                    title={buyOutlier || sellOutlier ? `Raw CoinGecko Beta avg price (${fmtPrice(tr.avgBuyPriceUsd)} / ${fmtPrice(tr.avgSellPriceUsd)}) differs >10× from spot (${fmtPrice(spot)}) — masked as multi-hop/arb outlier.` : undefined}
                                  >
                                    {buyOutlier || sellOutlier ? (
                                      <span className="text-slate-500">— (arb/outlier)</span>
                                    ) : (
                                      <>{buyText} / {sellText}</>
                                    )}
                                  </td>
                                  <td className="py-1.5 text-right">
                                    <button
                                      type="button"
                                      onClick={() => inspectWalletFromHolder(tr.address)}
                                      className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
                                    >
                                      Inspect →
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      <p className="mt-2 text-xs text-slate-500">
                        * CoinGecko <span className="mono">top_traders</span> (Beta) includes MEV/arbitrage bots and zero-cost-basis transfers; rows with $0 tracked buys are flagged as transfer-in rather than trading profit.
                        † Average fill prices &gt;10× or &lt;0.1× live spot are masked as multi-hop/arb outliers (hover cell for raw Beta value).
                      </p>
                    </>
                  );
                })() : concentration.accounts.length > 0 ? (() => {
                  const visibleAccounts = showAllHolders ? concentration.accounts : concentration.accounts.slice(0, 10);
                  const hiddenAccounts = concentration.accounts.length - visibleAccounts.length;
                  return (
                  <>
                    <div className="grid gap-3 sm:grid-cols-4">
                      {[[1, concentration.top1SharePct], [3, concentration.top3SharePct], [5, concentration.top5SharePct], [10, concentration.top10SharePct]].map(([n, v]) => (
                        <div key={n} className="rounded-xl bg-slate-800/60 p-3">
                          <p className="text-xs text-slate-400">Top {n} {concentration.sourceKind === "coingecko-top-holders" ? "holder" : "token account"}{n === 1 ? "" : "s"}</p>
                          <p className="mt-1 text-xl font-black tabular-nums">{v != null ? fmtPct(v as number) : "—"}</p>
                          <p className="text-[11px] text-slate-500">of total supply</p>
                        </div>
                      ))}
                    </div>
                    <p className="mb-1 mt-3 text-[11px] text-slate-500 sm:hidden">Swipe horizontally to see all holder columns →</p>
                    <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label="Holder concentration table; scroll horizontally on narrow screens">
                      <table className="w-full min-w-[680px] text-sm tabular-nums">
                        <thead>
                          <tr className="border-b border-slate-700 text-left text-xs uppercase text-slate-400">
                            <th className="py-1.5 pr-2">#</th>
                            <th className="py-1.5 pr-2">{concentration.sourceKind === "coingecko-top-holders" ? "Wallet address / label" : "Token account"}</th>
                            <th className="py-1.5 pr-2 text-right">Balance</th>
                            <th className="py-1.5 pr-2 text-right">Value (USD)</th>
                            <th className="py-1.5 pr-2 text-right">Share</th>
                            {concentration.sourceKind === "coingecko-top-holders" && <th className="py-1.5 text-right">Forensics</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {visibleAccounts.map((a, i) => {
                            const isLp = a.label?.trim().toUpperCase() === "LP";
                            return (
                              <tr key={`${a.address}-${a.rank}-${i}`} className="border-b border-slate-800">
                                <td className="py-1.5 pr-2">{a.rank || i + 1}</td>
                                <td className="py-1.5 pr-2 mono text-xs">
                                  <a className="text-sky-400 underline" href={`https://solscan.io/account/${a.address}`} target="_blank" rel="noreferrer">{truncMint(a.address)}</a>
                                  {a.label ? (
                                    <span className={`ml-2 rounded px-1.5 py-0.5 font-sans text-[10px] font-bold ${isLp ? "bg-sky-500/20 text-sky-300" : "bg-slate-700 text-slate-200"}`}>
                                      {a.label}
                                    </span>
                                  ) : null}
                                  <span className="ml-2 font-sans text-slate-500">({a.accountType})</span>
                                </td>
                                <td className="py-1.5 pr-2 text-right">{fmtNum(a.uiAmount, 2)}</td>
                                <td className="py-1.5 pr-2 text-right font-semibold text-slate-200">{a.valueUsd != null ? fmtUsdFull(a.valueUsd) : "—"}</td>
                                <td className="py-1.5 pr-2 text-right">{a.sharePctOfSupply != null ? fmtPct(a.sharePctOfSupply) : "—"}</td>
                                {concentration.sourceKind === "coingecko-top-holders" && (
                                  <td className="py-1.5 text-right">
                                    {!isLp ? (
                                      <button
                                        type="button"
                                        onClick={() => inspectWalletFromHolder(a.address)}
                                        className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
                                      >
                                        Inspect →
                                      </button>
                                    ) : (
                                      <span className="text-[11px] text-slate-500">pool vault</span>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {concentration.accounts.length > 10 && (
                      <button
                        type="button"
                        onClick={() => setShowAllHolders((v) => !v)}
                        className="mt-2 rounded-lg border border-slate-700 bg-slate-900/70 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-slate-500 hover:text-white"
                      >
                        {showAllHolders
                          ? "Show top 10 holders"
                          : `Show all ${concentration.accounts.length} CoinGecko top holders (+${hiddenAccounts} more)`}
                      </button>
                    )}
                  </>
                  );
                })() : (
                  <p className="text-sm text-amber-300">Largest-account data is unavailable right now — no concentration shares are reported, not estimated.</p>
                )}
                {concTab === "holders" && <p className="mt-3 text-xs text-slate-500">{concentration.note}</p>}
                <p className="mt-1 text-xs text-slate-500">
                  Source:{" "}
                  {concTab === "traders"
                    ? "CoinGecko Onchain API top_traders (Beta)"
                    : concentration.source}
                  {concentration.holdersChart?.available ? " · holders_chart (7d)" : ""}
                  {concentration.tokenMeta?.available ? " · tokens/{mint}/info" : ""}
                  {" · "}Fetched {fmtDateTime(concentration.fetchedAt)}
                  {concTab === "holders" && concentration.coinGeckoLastUpdatedAt ? ` · CoinGecko updated ${fmtDateTime(concentration.coinGeckoLastUpdatedAt)}` : ""}.
                </p>
                {concentration.coinGeckoHoldersReason && (
                  <p className="mt-1 text-xs text-slate-500">CoinGecko top_holders: unavailable — {concentration.coinGeckoHoldersReason}</p>
                )}
              </>
            ) : (
              <p className="text-sm text-slate-400">Concentration data unavailable for this token.</p>
            )}
          </section>

          {/* Embed + share */}
          <section id="share" className="card mb-6 p-4 sm:p-5">
            <h2 className="mb-3 text-lg font-bold">Share &amp; embed</h2>
            <div className="flex flex-wrap gap-2">
              {exit && (
                <ShareCardButton
                  symbol={symbol}
                  mint={mint}
                  priceUsd={analyze.token.priceUsd}
                  fdvUsd={analyze.token.fdvUsd}
                  fetchedAt={fetchedAt}
                  rows={exit.rows}
                  probes={exit.probes}
                  fragility={fragility}
                  intel={exitIntel}
                />
              )}
              <button className="btn btn-primary" onClick={() => copy("report", reportUrl)}>{copied === "report" ? "Link copied ✓" : "Copy report link"}</button>
              <button className="btn" onClick={() => copy("x", xSummary)}>{copied === "x" ? "Summary copied ✓" : "Copy summary for X"}</button>
              <button className="btn border-sky-500/40 text-sky-200 hover:border-sky-400" onClick={() => copy("xthread", xThread)} disabled={exitLoading || concLoading || !exit}>
                {exitLoading || concLoading ? "Preparing X thread…" : copied === "xthread" ? "3-post X thread copied ✓" : "Copy X thread (3 posts)"}
              </button>
              <button className="btn" onClick={() => copy("iframe", iframeSnippet)}>{copied === "iframe" ? "Embed code copied ✓" : "Copy embed <iframe>"}</button>
              <button className="btn" onClick={downloadBrief} disabled={briefBusy}>{briefBusy ? "Building…" : "⬇ Download research brief (.md)"}</button>
              <a className="btn" href={embedUrl} target="_blank" rel="noreferrer">Open embed card ↗</a>
            </div>
            <pre className="mono mt-3 overflow-x-auto rounded-lg bg-black/50 p-3 text-xs text-slate-300">{iframeSnippet}</pre>
            <p className="mt-2 text-xs text-slate-500">The embed card is a standalone page with no navigation, designed to be iframed into a blog, newsletter or dashboard. The snippet uses this site&apos;s own URL — no public domain is hardcoded. The research brief (.md) exports the comparison, wallet, and concentration findings with numbers, sources, timestamps, methodology, and limitations.</p>
          </section>

          {/* Methodology */}
          <section className="card mb-6 p-4 sm:p-5 text-sm">
            <h2 className="mb-3 text-lg font-bold">Methodology &amp; sources</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-slate-300">
              <li>Price, FDV, volume, multi-pool dispersion, trades, 168h OHLCV, trending pools, ticker search, holder distribution, 7d holder growth, and smart-money top traders: <b>CoinGecko Onchain API</b> — <span className="mono text-xs">/onchain/networks/solana/tokens/{"{mint}"}</span>, <span className="mono text-xs">…/info</span>, <span className="mono text-xs">…/pools</span>, <span className="mono text-xs">/pools/{"{pool}"}</span>, <span className="mono text-xs">…/trades</span>, <span className="mono text-xs">…/ohlcv/hour</span> (168h), <span className="mono text-xs">…/trending_pools</span>, <span className="mono text-xs">/search/pools</span>, <span className="mono text-xs">…/top_holders</span>, <span className="mono text-xs">…/holders_chart</span>, and <span className="mono text-xs">…/top_traders</span>. Every figure carries a live fetch timestamp; data older than 120s is flagged stale.</li>
              <li>Exit quotes: <b>Jupiter Swap API v2</b> — <span className="mono text-xs">GET /swap/v2/order</span> without a taker (quote-only, transaction: null). No wallet connection, no signing, no on-chain transaction. Quotes are not executed transactions.</li>
              <li>Estimated execution shortfall = (USD sold − USDC received) / USD sold, against the CoinGecko spot reference price at fetch time. Positive = cost; negative = price improvement (the routed quote beat the spot reference). It includes fee + routing + effective price — that is why it is larger than Jupiter&apos;s priceImpactPct, which is shown as reported for transparency.</li>
              <li>Fee: Jupiter&apos;s platform fee is already included in the quote and deducted automatically (Jupiter docs), so the fee shown is informational only and is never subtracted from the amount received. Net proceeds = USDC received (<span className="mono text-xs">totalOutputAmount</span> when present, else <span className="mono text-xs">outAmount</span>).</li>
              <li>Decimals and SPL / Token-2022 mint &amp; freeze authorities (including transfer-fee and permanent-delegate extensions) are read directly via Solana JSON-RPC <span className="mono text-xs">getAccountInfo(jsonParsed)</span> (with <span className="mono text-xs">getTokenSupply</span> fallback) and cross-checked against CoinGecko; a decimal mismatch refuses exit sizing instead of silently picking one value.</li>
              <li>Exit ladder: bounded live Jupiter probe quotes (grid $250 / $1k / $5k / $25k / $100k, + $200k only if $100k still fits 10%), stopping once shortfall exceeds 10%. Bracketed thresholds get one verification quote at the estimated size. Capped entries are “at least” the largest tested size — not a true maximum. Server cache is 60s; Jupiter keyless requests are serialized at 0.5 RPS (2.1s spacing) with bounded Retry-After/backoff, deduplicated in-flight, and optional <span className="mono text-xs">JUPITER_API_KEY</span> (free key = 1 RPS). This limiter is process-local; it does not coordinate separate serverless instances.</li>
              <li>Comparison: identical USD sizes per token, cheapest token per size, insights computed from the live numbers. Wallet analysis is read-only via Solana RPC <span className="mono text-xs">getTokenAccountsByOwner</span> for classic + Token-2022, then CoinGecko <span className="mono text-xs">tokens/multi</span> batch pricing. Up to 100 mints are priced, up to 10 market holdings quoted; every omitted, unpriced, rate-limited, timed-out, no-route or decimals-conflict holding is disclosed separately and never counted as zero. Existing USDC is counted at nominal value and is not quoted. Native SOL is outside this SPL-token scan.</li>
              <li>Holder concentration prefers CoinGecko <span className="mono text-xs">top_holders</span> (Analyst+, wallet addresses/labels). If unavailable, it falls back to Solana RPC <span className="mono text-xs">getTokenLargestAccounts</span> raw token accounts. Neither is a verified beneficial-ownership breakdown: one owner can control several accounts and program/liquidity-vault accounts may have unknown owners; account concentration can understate owner concentration and is never an upper bound.</li>
              <li><b>Known limitations:</b> CoinGecko <span className="mono text-xs">top_holders</span> requires Analyst+ and is still Beta; Demo keys get an explicit unavailable reason, not a fabricated list. The pool-only column and dashed curve are a single-pool x·y=k model, not a quote; slider previews are log-interpolated between live probes until you click Quote live. Locked-liquidity % is the raw CoinGecko field value, shown un-rescaled (its unit is not stated in the docs). Quotes are point-in-time; re-quote before any real trade.</li>
              <li>Not financial advice. ExitReality is an analytics demo built for the CoinGecko × Superteam Long Tail hackathon (Analytics, Data &amp; Media).</li>
            </ul>
          </section>
        </>
      ) : null}

      <footer className="pb-8 text-center text-xs text-slate-400">
        ExitReality · Data by <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> · Quotes: Jupiter Swap API v2 (quote-only) · Decimals &amp; concentration: Solana RPC / CoinGecko top_holders · All numbers live, with source + timestamp. API keys stay server-side.
      </footer>
    </main>
  );
}
