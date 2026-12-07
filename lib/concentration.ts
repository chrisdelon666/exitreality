// P1 holder concentration. Prefer the official CoinGecko top_holders endpoint
// (Analyst+; wallet addresses/labels) and fall back to Solana RPC
// getTokenLargestAccounts only when the endpoint is unavailable or fails.
//
// Semantics: neither source is a verified beneficial-ownership breakdown.
// Token accounts can be shared by one owner, and program/liquidity-vault
// accounts can have unknown beneficial owners. We therefore never present
// account concentration as human-owner concentration or as an upper bound.
import { getAnalyze, type AnalyzeData } from "./analyze";
import { cgGetTopHolders, type CgTopHoldersResult } from "./coingecko";
import { rpcGetTokenLargestAccounts, rpcGetTokenSupply } from "./solana";
import { classifyWalletError } from "./wallet";

export const HOLDER_OWNERSHIP_CAVEAT =
  "Token accounts are not owners. Concentration is not a verified beneficial-ownership breakdown: one owner can control several token accounts, and program or liquidity-vault accounts may have unknown beneficial owners. Token-account concentration can understate owner concentration and must not be read as an upper bound. Treat it as a watch item, never as proof of manipulation or human ownership.";

/** Kept for imports from the previous release; same corrected semantics. */
export const TOKEN_ACCOUNT_NOTE = HOLDER_OWNERSHIP_CAVEAT;

export type ConcentrationSourceKind = "coingecko-top-holders" | "solana-rpc-token-accounts";

export interface ConcentrationAccount {
  address: string;
  uiAmount: number;
  sharePctOfSupply: number | null;
  rank: number;
  label: string | null;
  valueUsd: number | null;
  /** What the address is: CoinGecko wallet holder, raw SPL token account, or unknown. */
  accountType: "wallet-address" | "token-account" | "unknown";
  /** Owner authority if known; raw RPC token accounts do not expose it here. */
  ownerAuthority: string | null;
  /** Beneficial ownership is unverified for every source we use. */
  beneficialOwnership: "unverified";
}

export interface ConcentrationData {
  mint: string;
  symbol: string;
  fetchedAt: string;
  source: string;
  sourceKind: ConcentrationSourceKind | "unavailable";
  /** True only when live CoinGecko top_holders data was used. */
  coinGeckoHoldersAvailable: boolean;
  coinGeckoHoldersReason: string | null;
  coinGeckoLastUpdatedAt: string | null;
  accounts: ConcentrationAccount[];
  top1SharePct: number | null;
  top3SharePct: number | null;
  top5SharePct: number | null;
  top10SharePct: number | null;
  totalSupplyUi: number | null;
  note: string;
  ownershipCaveat: string;
  /** False when a transient holder-endpoint error forced an RPC fallback. */
  complete: boolean;
}

function sumTop(accounts: ConcentrationAccount[], n: number): number | null {
  const values = accounts.slice(0, n).map((a) => a.sharePctOfSupply);
  if (values.some((v) => v == null)) return null;
  return (values as number[]).reduce((s, v) => s + v, 0);
}

function fromCoinGecko(
  mint: string,
  symbol: string,
  fetchedAt: string,
  result: CgTopHoldersResult,
  totalSupplyUi: number | null
): ConcentrationData | null {
  if (!result.available || result.holders.length === 0) return null;
  const accounts: ConcentrationAccount[] = result.holders.map((h, i) => ({
    address: h.address,
    uiAmount: h.amount != null && Number.isFinite(Number(h.amount)) ? Number(h.amount) : 0,
    sharePctOfSupply: h.percentage,
    rank: h.rank || i + 1,
    label: h.label,
    valueUsd: h.valueUsd,
    accountType: "wallet-address",
    ownerAuthority: h.address,
    beneficialOwnership: "unverified",
  }));
  const top10 = sumTop(accounts, 10);
  return {
    mint,
    symbol,
    fetchedAt,
    source: "CoinGecko Onchain API top_holders (wallet addresses/labels; Beta)",
    sourceKind: "coingecko-top-holders",
    coinGeckoHoldersAvailable: true,
    coinGeckoHoldersReason: null,
    coinGeckoLastUpdatedAt: result.lastUpdatedAt,
    accounts,
    top1SharePct: sumTop(accounts, 1),
    top3SharePct: sumTop(accounts, 3),
    top5SharePct: sumTop(accounts, 5),
    top10SharePct: top10,
    totalSupplyUi,
    note:
      `CoinGecko top_holders reports wallet addresses/labels, not a verified beneficial owner. ` +
      `${HOLDER_OWNERSHIP_CAVEAT} ` +
      (top10 != null ? `The top 10 listed addresses together hold ${top10.toFixed(2)}% of supply.` : "The top-10 share is unavailable because at least one percentage was missing."),
    ownershipCaveat: HOLDER_OWNERSHIP_CAVEAT,
    complete: true,
  };
}

function fromRpc(
  mint: string,
  symbol: string,
  fetchedAt: string,
  largest: Awaited<ReturnType<typeof rpcGetTokenLargestAccounts>>,
  supplyUi: number | null
): ConcentrationData {
  const totalSupplyUi = largest?.totalSupplyUi ?? supplyUi ?? null;
  if (!largest || largest.accounts.length === 0 || totalSupplyUi == null || totalSupplyUi <= 0) {
    return {
      mint,
      symbol,
      fetchedAt,
      source: "Solana RPC getTokenLargestAccounts + getTokenSupply (unavailable); CoinGecko top_holders not used",
      sourceKind: "unavailable",
      coinGeckoHoldersAvailable: false,
      coinGeckoHoldersReason: null,
      coinGeckoLastUpdatedAt: null,
      accounts: [],
      top1SharePct: null,
      top3SharePct: null,
      top5SharePct: null,
      top10SharePct: null,
      totalSupplyUi,
      note:
        `${HOLDER_OWNERSHIP_CAVEAT} Largest-account data is unavailable right now: the RPC returned no largest accounts or no total supply. ` +
        "No concentration shares are reported; nothing is estimated or fabricated.",
      ownershipCaveat: HOLDER_OWNERSHIP_CAVEAT,
      complete: false,
    };
  }
  const accounts: ConcentrationAccount[] = largest.accounts.map((a, i) => ({
    address: a.address,
    uiAmount: a.uiAmount,
    sharePctOfSupply: (a.uiAmount / totalSupplyUi) * 100,
    rank: i + 1,
    label: null,
    valueUsd: null,
    accountType: "token-account",
    ownerAuthority: null,
    beneficialOwnership: "unverified",
  }));
  const top10 = sumTop(accounts, 10);
  return {
    mint,
    symbol,
    fetchedAt,
    source: "Solana RPC getTokenLargestAccounts + getTokenSupply (raw token accounts)",
    sourceKind: "solana-rpc-token-accounts",
    coinGeckoHoldersAvailable: false,
    coinGeckoHoldersReason: null,
    coinGeckoLastUpdatedAt: null,
    accounts,
    top1SharePct: sumTop(accounts, 1),
    top3SharePct: sumTop(accounts, 3),
    top5SharePct: sumTop(accounts, 5),
    top10SharePct: top10,
    totalSupplyUi,
    note:
      `${HOLDER_OWNERSHIP_CAVEAT} These are raw SPL token accounts, not SPL owner authorities; the RPC call does not expose the owner or beneficial owner. ` +
      (top10 != null ? `The top 10 token accounts together hold ${top10.toFixed(2)}% of supply.` : ""),
    ownershipCaveat: HOLDER_OWNERSHIP_CAVEAT,
    complete: true,
  };
}

export interface ConcentrationDeps {
  analyze: (mint: string) => Promise<AnalyzeData>;
  getTopHolders: (mint: string, limit: number) => Promise<CgTopHoldersResult>;
  getLargestAccounts: typeof rpcGetTokenLargestAccounts;
  getSupply: typeof rpcGetTokenSupply;
}

export async function getConcentration(mint: string, overrides: Partial<ConcentrationDeps> = {}): Promise<ConcentrationData> {
  const fetchedAt = new Date().toISOString();
  const deps: ConcentrationDeps = {
    analyze: getAnalyze,
    getTopHolders: cgGetTopHolders,
    getLargestAccounts: rpcGetTokenLargestAccounts,
    getSupply: rpcGetTokenSupply,
    ...overrides,
  };
  const analysis = await deps.analyze(mint);
  let cgResult: CgTopHoldersResult | null = null;
  let cgError: string | null = null;
  try {
    cgResult = await deps.getTopHolders(mint, 10);
  } catch (e) {
    const c = classifyWalletError(e);
    cgError = `${c.kind}${c.status != null ? ` HTTP ${c.status}` : ""}: ${c.message}`;
  }
  const [largest, supply] = await Promise.all([
    deps.getLargestAccounts(mint, 10),
    deps.getSupply(mint),
  ]);
  const totalSupplyUi = largest?.totalSupplyUi ?? supply?.uiAmount ?? null;

  const cgData = cgResult
    ? fromCoinGecko(mint, analysis.symbol, fetchedAt, {
        ...cgResult,
        reason: cgResult.reason ?? cgError,
      }, totalSupplyUi)
    : null;
  if (cgData) return cgData;

  const rpcData = fromRpc(mint, analysis.symbol, fetchedAt, largest, totalSupplyUi);
  const reason = cgError ?? cgResult?.reason ?? null;
  const transient = reason != null && /rate-limit|timeout|server-error|network-error|upstream-error/i.test(reason);
  return {
    ...rpcData,
    coinGeckoHoldersReason: reason,
    complete: rpcData.complete && !transient,
    note:
      `${rpcData.note} CoinGecko top_holders was not used: ${reason ?? "no holder data returned"}.`,
  };
}
