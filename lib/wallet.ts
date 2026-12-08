// P1 wallet exit analysis: list a wallet's SPL token holdings, price them
// with CoinGecko's batch token endpoint, and quote selling each holding's FULL
// balance via Jupiter (quote-only, no taker). Nothing is executed, signed, or
// connected.
//
// P0 correctness invariants:
// - Existing USDC is counted at its nominal amount and is NEVER sent to a
//   USDC->USDC Jupiter quote. Existing stablecoin value and simulated sale
//   proceeds are reported separately.
// - No arbitrary pre-valuation truncation. All mints are aggregated, a bounded
//   number are priced in one/two documented batch calls, and every omission,
//   conflict, missing price, and transient failure is disclosed.
// - 429/timeout/5xx are transient, never converted to zero or a permanent
//   "unpriced" verdict.
import { cgGetTokensMulti, UpstreamError, type CgBatchToken } from "./coingecko";
import { jupQuote, type JupiterQuote } from "./jupiter";
import { executionShortfallPct, resolveDecimals } from "./math";
import {
  rpcGetTokenAccountsByOwnerScan,
  type TokenAccountsScan,
} from "./solana";
import { USDC_DECIMALS, USDC_MINT, knownToken } from "./tokens";

export type WalletRoute =
  | "ok"
  | "no-route"
  | "not-quoted"
  | "stablecoin"
  | "quote-error"
  | "pricing-unavailable"
  | "unpriced"
  | "pricing-omitted"
  | "decimals-conflict";

export type WalletPriceStatus =
  | "market"
  | "stablecoin-nominal"
  | "unpriced"
  | "temporarily-unavailable"
  | "pricing-omitted"
  | "decimals-conflict";

export type WalletIssueKind =
  | "rate-limit"
  | "timeout"
  | "server-error"
  | "network-error"
  | "invalid-request"
  | "auth"
  | "no-route"
  | "missing-price"
  | "unsupported"
  | "decimals-conflict"
  | "pricing-omitted"
  | "quote-omitted"
  | "upstream-error";

export interface WalletIssue {
  mint: string;
  symbol?: string;
  kind: WalletIssueKind;
  reason: string;
  status: number | null;
  retryable: boolean;
}

export interface WalletHolding {
  mint: string;
  symbol: string;
  name: string;
  balanceUi: number;
  balanceAtomic: string;
  priceUsd: number | null;
  valueUsd: number | null;
  decimals: number;
  decimalsSource: "coingecko" | "solana-rpc" | "known" | "stablecoin" | "unresolved";
  pricingStatus: WalletPriceStatus;
  route: WalletRoute;
  outUsd: number | null;
  executionShortfallPct: number | null;
  router: string | null;
  feeBps: number | null;
  isStablecoin: boolean;
  note: string | null;
}

export interface WalletData {
  address: string;
  fetchedAt: string;
  source: string;
  holdings: WalletHolding[];
  /** Legacy display list; mirrors all non-ok issues. Data is also in `issues`. */
  unsupported: { mint: string; symbol?: string; reason: string }[];
  issues: WalletIssue[];
  coverage: {
    accountsScanned: number;
    mintsFound: number;
    pricedCount: number;
    quotedCount: number;
    stablecoinCount: number;
    pricingOmittedCount: number;
    quoteOmittedCount: number;
    scanTruncated: boolean;
    nativeSolIncluded: false;
    quoteCoveragePctOfMarketValue: number | null;
  };
  totals: {
    totalValueUsd: number;
    coveredValueUsd: number;
    existingStablecoinUsd: number;
    simulatedProceedsUsd: number;
    totalProceedsUsd: number;
    totalShortfallPct: number | null;
    simulatedShortfallPct: number | null;
    quotedCount: number;
    holdingCount: number;
    discoveredCount: number;
    pricingOmittedCount: number;
    quoteOmittedCount: number;
    coveragePct: number;
  };
  complete: boolean;
  note: string;
}

export interface WalletDeps {
  getAccounts: (address: string) => Promise<TokenAccountsScan | null>;
  getTokenBatch: (mints: string[]) => Promise<CgBatchToken[]>;
  quote: (mint: string, amountAtomic: bigint, slippageBps: number) => Promise<JupiterQuote>;
}

const MAX_PRICED_HOLDINGS = 100;
const MAX_QUOTES = 10;

function statusOf(e: unknown): number | null {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

/** Classify every material upstream failure mode; never treat a transient one as permanent. */
export function classifyWalletError(e: unknown): {
  kind: WalletIssueKind;
  status: number | null;
  retryable: boolean;
  message: string;
} {
  const status = statusOf(e);
  const name = e instanceof Error ? e.name : "";
  const message = e instanceof Error ? e.message : String(e);
  const lower = message.toLowerCase();
  if (status === 429) return { kind: "rate-limit", status, retryable: true, message };
  if (status === 408 || status === 504 || name === "TimeoutError" || name === "AbortError" || lower.includes("timed out"))
    return { kind: "timeout", status, retryable: true, message };
  // A Jupiter no-route body is intentionally surfaced as 502; classify it by
  // message before the generic 5xx branch so it is not retried as transient.
  if (status === 404 || lower.includes("no route")) return { kind: "no-route", status, retryable: false, message };
  if (status != null && status >= 500) return { kind: "server-error", status, retryable: true, message };
  if (status === 401 || status === 403) return { kind: "auth", status, retryable: false, message };
  if (status === 400 || status === 422) return { kind: "invalid-request", status, retryable: false, message };
  if (e instanceof TypeError || lower.includes("fetch failed") || lower.includes("network"))
    return { kind: "network-error", status, retryable: true, message };
  // Unknown errors are treated as transient so a temporary upstream hiccup
  // never becomes a permanent unpriced verdict.
  return { kind: "upstream-error", status, retryable: true, message };
}

function safeBalance(atomic: bigint, decimals: number): number {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return 0;
  return Number(atomic) / 10 ** decimals;
}

function issueReason(kind: WalletIssueKind, message: string): string {
  switch (kind) {
    case "rate-limit":
      return `temporarily rate-limited by upstream (${message}); not priced as zero — retry`;
    case "timeout":
      return `upstream timed out (${message}); not priced as zero — retry`;
    case "server-error":
      return `upstream server error (${message}); not priced as zero — retry`;
    case "network-error":
      return `network error reaching upstream (${message}); not priced as zero — retry`;
    case "auth":
      return `upstream credential/plan rejected this request (${message})`;
    case "no-route":
      return `no Jupiter route for this holding (${message})`;
    case "missing-price":
      return `CoinGecko returned no usable price for this holding (not zero — unpriced)`;
    case "decimals-conflict":
      return "CoinGecko and Solana RPC disagree on decimals; excluded from trusted valuation and quotes";
    case "pricing-omitted":
      return "outside the bounded batch-pricing set; balance is shown but not valued";
    case "quote-omitted":
      return `beyond the ${MAX_QUOTES}-quote bound (only the ${MAX_QUOTES} largest market holdings are quoted)`;
    default:
      return message;
  }
}

function addIssue(
  issues: WalletIssue[],
  mint: string,
  symbol: string | undefined,
  kind: WalletIssueKind,
  reason: string,
  status: number | null,
  retryable: boolean
): void {
  issues.push({ mint, symbol, kind, reason, status, retryable });
}

export async function analyzeWallet(
  address: string,
  overrides: Partial<WalletDeps> = {}
): Promise<WalletData> {
  const fetchedAt = new Date().toISOString();
  const deps: WalletDeps = {
    getAccounts: rpcGetTokenAccountsByOwnerScan,
    getTokenBatch: cgGetTokensMulti,
    quote: jupQuote,
    ...overrides,
  };

  const scan = await deps.getAccounts(address);
  if (scan === null) throw new UpstreamError("solana-rpc", 503, "Solana RPC getTokenAccountsByOwner unavailable");

  // Aggregate per mint before any valuation. Multiple token accounts for the
  // same mint must not be double-counted, and no mint is dropped at this stage.
  const byMint = new Map<string, { atomic: bigint; decimals: number; accountCount: number }>();
  for (const a of scan.accounts) {
    if (!a || a.tokenAmount.uiAmount <= 0) continue;
    const atomic = BigInt(a.tokenAmount.amount);
    const prev = byMint.get(a.mint);
    if (prev) {
      prev.atomic += atomic;
      prev.accountCount += 1;
    } else {
      byMint.set(a.mint, { atomic, decimals: a.tokenAmount.decimals, accountCount: 1 });
    }
  }
  const mints = [...byMint.keys()];
  const marketMints = mints.filter((m) => m !== USDC_MINT);
  const pricingMints = marketMints.slice(0, MAX_PRICED_HOLDINGS);
  const pricingOmittedMints = marketMints.slice(MAX_PRICED_HOLDINGS);

  const issues: WalletIssue[] = [];
  const holdings: WalletHolding[] = [];
  let tokenMap = new Map<string, CgBatchToken>();
  let pricingFailure: ReturnType<typeof classifyWalletError> | null = null;

  if (pricingMints.length > 0) {
    try {
      const batch = await deps.getTokenBatch(pricingMints);
      tokenMap = new Map(batch.map((t) => [t.mint, t]));
    } catch (e) {
      pricingFailure = classifyWalletError(e);
    }
  }

  // USDC first: nominal 1:1 accounting, no quote, no fee, no shortfall.
  for (const mint of mints) {
    if (mint !== USDC_MINT) continue;
    const { atomic, decimals: rpcDecimals } = byMint.get(mint)!;
    const resolved = resolveDecimals(USDC_DECIMALS, rpcDecimals, USDC_DECIMALS);
    const decimals = resolved.decimals ?? rpcDecimals;
    const balanceUi = safeBalance(atomic, decimals);
    if (resolved.conflict) {
      addIssue(issues, mint, "USDC", "decimals-conflict", issueReason("decimals-conflict", "USDC decimals conflict"), null, false);
      holdings.push({
        mint, symbol: "USDC", name: "USD Coin", balanceUi, balanceAtomic: atomic.toString(),
        priceUsd: null, valueUsd: null, decimals, decimalsSource: "unresolved",
        pricingStatus: "decimals-conflict", route: "decimals-conflict", outUsd: null,
        executionShortfallPct: null, router: null, feeBps: null, isStablecoin: true,
        note: "Excluded from trusted value because RPC decimals disagree with USDC's 6 decimals.",
      });
      continue;
    }
    holdings.push({
      mint,
      symbol: "USDC",
      name: "USD Coin",
      balanceUi,
      balanceAtomic: atomic.toString(),
      priceUsd: 1,
      valueUsd: balanceUi,
      decimals,
      decimalsSource: "stablecoin",
      pricingStatus: "stablecoin-nominal",
      route: "stablecoin",
      outUsd: balanceUi,
      executionShortfallPct: 0,
      router: null,
      feeBps: 0,
      isStablecoin: true,
      note:
        "Existing USDC counted at its nominal amount; no USDC->USDC quote was requested. " +
        "Nominal accounting does not guarantee exactly $1.00 in every market condition.",
    });
  }

  // Price every market mint in the bounded set via the documented batch endpoint.
  for (const mint of pricingMints) {
    const { atomic, decimals: rpcDecimals } = byMint.get(mint)!;
    const known = knownToken(mint);
    const meta = tokenMap.get(mint);
    const symbol = meta?.symbol ?? known?.symbol ?? mint.slice(0, 6);
    const name = meta?.name ?? known?.name ?? "Unknown token";

    if (pricingFailure) {
      holdings.push({
        mint, symbol, name, balanceUi: safeBalance(atomic, rpcDecimals), balanceAtomic: atomic.toString(),
        priceUsd: null, valueUsd: null, decimals: rpcDecimals,
        decimalsSource: "solana-rpc", pricingStatus: "temporarily-unavailable",
        route: "pricing-unavailable", outUsd: null, executionShortfallPct: null,
        router: null, feeBps: null, isStablecoin: false,
        note: issueReason(pricingFailure.kind, pricingFailure.message),
      });
      addIssue(issues, mint, symbol, pricingFailure.kind, issueReason(pricingFailure.kind, pricingFailure.message), pricingFailure.status, pricingFailure.retryable);
      continue;
    }

    if (!meta && !known) {
      holdings.push({
        mint, symbol, name, balanceUi: safeBalance(atomic, rpcDecimals), balanceAtomic: atomic.toString(),
        priceUsd: null, valueUsd: null, decimals: rpcDecimals,
        decimalsSource: "solana-rpc", pricingStatus: "unpriced",
        route: "unpriced", outUsd: null, executionShortfallPct: null,
        router: null, feeBps: null, isStablecoin: false,
        note: "CoinGecko did not return token metadata for this mint; the balance is not valued.",
      });
      addIssue(issues, mint, symbol, "unsupported", "CoinGecko did not return token metadata for this mint; balance is shown but not valued", null, false);
      continue;
    }

    const resolved = resolveDecimals(meta?.decimals ?? null, rpcDecimals, known?.decimals ?? null);
    const decimals = resolved.decimals ?? rpcDecimals;
    const balanceUi = safeBalance(atomic, decimals);
    if (resolved.conflict) {
      holdings.push({
        mint, symbol, name, balanceUi, balanceAtomic: atomic.toString(),
        priceUsd: meta?.priceUsd ?? null, valueUsd: null, decimals,
        decimalsSource: "unresolved", pricingStatus: "decimals-conflict",
        route: "decimals-conflict", outUsd: null, executionShortfallPct: null,
        router: null, feeBps: null, isStablecoin: false,
        note: issueReason("decimals-conflict", "decimals mismatch"),
      });
      addIssue(issues, mint, symbol, "decimals-conflict", issueReason("decimals-conflict", "decimals mismatch"), null, false);
      continue;
    }
    if (meta?.priceUsd == null || !Number.isFinite(meta.priceUsd) || meta.priceUsd <= 0) {
      holdings.push({
        mint, symbol, name, balanceUi, balanceAtomic: atomic.toString(),
        priceUsd: null, valueUsd: null, decimals,
        decimalsSource: resolved.decimals === meta?.decimals ? "coingecko" : "solana-rpc",
        pricingStatus: "unpriced", route: "unpriced", outUsd: null,
        executionShortfallPct: null, router: null, feeBps: null, isStablecoin: false,
        note: "CoinGecko returned no usable price; the balance is not valued (not zero).",
      });
      addIssue(issues, mint, symbol, "missing-price", issueReason("missing-price", "no price"), null, false);
      continue;
    }

    holdings.push({
      mint, symbol, name, balanceUi, balanceAtomic: atomic.toString(),
      priceUsd: meta.priceUsd, valueUsd: balanceUi * meta.priceUsd, decimals,
      decimalsSource: resolved.decimals === meta.decimals ? "coingecko" : "solana-rpc",
      pricingStatus: "market", route: "not-quoted", outUsd: null,
      executionShortfallPct: null, router: null, feeBps: null, isStablecoin: false,
      note: null,
    });
  }

  // Explicitly disclose mints beyond the bounded pricing set; never silently
  // drop them from the response.
  for (const mint of pricingOmittedMints) {
    const { atomic, decimals } = byMint.get(mint)!;
    const known = knownToken(mint);
    const symbol = known?.symbol ?? mint.slice(0, 6);
    holdings.push({
      mint, symbol, name: known?.name ?? "Unknown token", balanceUi: safeBalance(atomic, decimals),
      balanceAtomic: atomic.toString(), priceUsd: null, valueUsd: null, decimals,
      decimalsSource: known ? "known" : "solana-rpc", pricingStatus: "pricing-omitted",
      route: "pricing-omitted", outUsd: null, executionShortfallPct: null,
      router: null, feeBps: null, isStablecoin: false,
      note: `Beyond the ${MAX_PRICED_HOLDINGS}-mint bounded batch-pricing set; balance shown but not valued.`,
    });
    addIssue(issues, mint, symbol, "pricing-omitted", issueReason("pricing-omitted", ""), null, false);
  }

  // Quote only market holdings, largest value first. Stablecoin and unpriced
  // holdings are never candidates for a quote.
  const quoteCandidates = holdings
    .filter((h) => h.pricingStatus === "market" && h.valueUsd != null)
    .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  const toQuote = quoteCandidates.slice(0, MAX_QUOTES);
  const notQuoted = quoteCandidates.slice(MAX_QUOTES);
  for (const h of notQuoted) {
    h.route = "not-quoted";
    h.note = issueReason("quote-omitted", "");
    addIssue(issues, h.mint, h.symbol, "quote-omitted", issueReason("quote-omitted", ""), null, false);
  }

  let quotedValue = 0;
  let simulatedProceeds = 0;
  let quotedCount = 0;
  for (const h of toQuote) {
    try {
      const q = await deps.quote(h.mint, BigInt(h.balanceAtomic), 50);
      h.outUsd = q.outUsd;
      h.router = q.router;
      h.feeBps = q.feeBps;
      h.executionShortfallPct = (h.valueUsd ?? 0) > 0 ? executionShortfallPct(q.outUsd, h.valueUsd ?? 0) : null;
      h.route = "ok";
      quotedValue += h.valueUsd ?? 0;
      simulatedProceeds += q.outUsd;
      quotedCount++;
    } catch (e) {
      const c = classifyWalletError(e);
      h.route = c.kind === "no-route" ? "no-route" : "quote-error";
      h.outUsd = null;
      h.note = issueReason(c.kind, c.message);
      addIssue(issues, h.mint, h.symbol, c.kind, issueReason(c.kind, c.message), c.status, c.retryable);
    }
  }

  // Stable holdings have no quote/fee/shortfall; count them as covered
  // realizable value, but keep market quote coverage separate.
  const stableHoldings = holdings.filter((h) => h.isStablecoin && h.valueUsd != null);
  const stableValue = stableHoldings.reduce((s, h) => s + (h.valueUsd ?? 0), 0);
  const marketValue = holdings
    .filter((h) => !h.isStablecoin && h.pricingStatus === "market" && h.valueUsd != null)
    .reduce((s, h) => s + (h.valueUsd ?? 0), 0);
  const totalValue = holdings.reduce((s, h) => s + (h.valueUsd ?? 0), 0);
  const coveredValue = quotedValue + stableValue;
  const totalProceeds = simulatedProceeds + stableValue;
  // REG-01: the aggregate shortfall denominator is only value we could
  // actually cover with a quote or nominal stablecoin balance. Unquoted,
  // no-route, and quote-error holdings remain in totalValue/coverage metrics
  // but must not be treated as 100% losses.
  const totalShortfallPct = coveredValue > 0 ? executionShortfallPct(totalProceeds, coveredValue) : null;
  const simulatedShortfallPct = quotedValue > 0 ? executionShortfallPct(simulatedProceeds, quotedValue) : null;
  const coveragePct = totalValue > 0 ? ((quotedValue + stableValue) / totalValue) * 100 : 0;
  const quoteCoveragePctOfMarketValue = marketValue > 0 ? (quotedValue / marketValue) * 100 : null;

  const pricedCount = holdings.filter((h) => h.valueUsd != null).length;
  const pricingOmittedCount = pricingOmittedMints.length;
  const quoteOmittedCount = notQuoted.length;
  const source =
    "Solana RPC getTokenAccountsByOwner + CoinGecko Onchain API batch tokens/multi + Jupiter Swap API v2 (quote-only, no taker)";
  const complete =
    issues.length === 0 &&
    !scan.scanTruncated &&
    pricingFailure === null &&
    pricingOmittedCount === 0 &&
    quoteOmittedCount === 0;

  const unsupported = issues.map((i) => ({ mint: i.mint, symbol: i.symbol, reason: i.reason }));
  const note =
    `Existing USDC is counted at nominal value (${stableValue.toFixed(2)} USDC) and is not swapped or charged a fee; ` +
    "this is not a guarantee that 1 USDC equals exactly $1.00 in every market condition. " +
    `Quoted market holdings: ${quotedCount}/${quoteCandidates.length}; quote coverage ${quoteCoveragePctOfMarketValue == null ? "n/a" : quoteCoveragePctOfMarketValue.toFixed(1) + "%"} of market value. ` +
    `Pricing coverage: ${pricedCount}/${holdings.length} discovered holding(s) valued; ${pricingOmittedCount} omitted from pricing, ${quoteOmittedCount} market holding(s) not quoted. ` +
    "Native SOL is outside this wallet scan (only SPL token accounts are covered). " +
    (scan.scanTruncated ? "The RPC hit its 1,000-account scan cap, so coverage is not claimed as complete. " : "") +
    "Unpriced, conflicting, rate-limited, timed-out and no-route holdings are excluded from proceeds and shortfall — never counted as zero.";

  // Sort holdings for clean display: quoted & nominal USDC holdings first by USD value,
  // followed by other priced holdings, followed by unpriced/omitted dust.
  const routePriority = (h: WalletHolding): number => {
    if (h.route === "ok") return 0;
    if (h.isStablecoin) return 1;
    if (h.valueUsd != null && h.valueUsd > 0) return 2;
    return 3;
  };
  holdings.sort((a, b) => {
    const pa = routePriority(a);
    const pb = routePriority(b);
    if (pa !== pb) return pa - pb;
    return (b.valueUsd ?? -1) - (a.valueUsd ?? -1);
  });

  return {
    address,
    fetchedAt,
    source,
    holdings,
    unsupported,
    issues,
    coverage: {
      accountsScanned: scan.accountCount,
      mintsFound: mints.length,
      pricedCount,
      quotedCount,
      stablecoinCount: stableHoldings.length,
      pricingOmittedCount,
      quoteOmittedCount,
      scanTruncated: scan.scanTruncated,
      nativeSolIncluded: false,
      quoteCoveragePctOfMarketValue,
    },
    totals: {
      totalValueUsd: totalValue,
      coveredValueUsd: coveredValue,
      existingStablecoinUsd: stableValue,
      simulatedProceedsUsd: simulatedProceeds,
      totalProceedsUsd: totalProceeds,
      totalShortfallPct,
      simulatedShortfallPct,
      quotedCount,
      holdingCount: pricedCount,
      discoveredCount: holdings.length,
      pricingOmittedCount,
      quoteOmittedCount,
      coveragePct,
    },
    complete,
    note,
  };
}
