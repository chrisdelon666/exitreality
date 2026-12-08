// Public Solana RPC (no key). Used only to cross-check token decimals via
// getTokenSupply — the same source of truth the chain itself reports.

const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
import { base58Decode, isValidSolanaAddress } from "./tokens";
export { base58Decode, isValidSolanaAddress };

async function rpcPost(method: string, params: unknown[]): Promise<any | null> {
  // One retry on RPC 429 (public mainnet-beta rate-limits some calls, e.g.
  // getTokenLargestAccounts, per-call). Any other failure returns null.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      if (!res.ok) return null;
      const b = await res.json();
      if (b?.error) {
        if (b.error?.code === 429 && attempt === 0) {
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        return null;
      }
      return b?.result ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

export interface MintAuthorities {
  program: "spl-token" | "spl-token-2022" | string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  hasTransferFeeExtension?: boolean;
  hasPermanentDelegateExtension?: boolean;
}

export interface MintAccountInfo {
  decimals: number | null;
  uiAmount: number | null;
  authorities: MintAuthorities | null;
}

/** Pure parser for Solana RPC getAccountInfo(jsonParsed) mint account data. */
export function parseMintAuthorities(value: any): MintAuthorities | null {
  const data = value?.data;
  const info = data?.parsed?.info;
  if (!info || typeof info !== "object") return null;
  const owner = typeof value?.owner === "string" ? value.owner : null;
  const rawProg = typeof data?.program === "string" ? data.program : null;
  const program =
    owner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" || rawProg === "spl-token-2022"
      ? "spl-token-2022"
      : owner === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" || rawProg === "spl-token"
      ? "spl-token"
      : rawProg;
  const mintAuthority = typeof info.mintAuthority === "string" && info.mintAuthority.length > 0 ? info.mintAuthority : null;
  const freezeAuthority = typeof info.freezeAuthority === "string" && info.freezeAuthority.length > 0 ? info.freezeAuthority : null;
  const exts = Array.isArray(info.extensions) ? info.extensions : [];
  const hasTransferFeeExtension = exts.some((e: any) => e?.extension === "transferFeeConfig");
  const hasPermanentDelegateExtension = exts.some((e: any) => e?.extension === "permanentDelegate");
  return {
    program,
    mintAuthority,
    freezeAuthority,
    mintAuthorityRevoked: mintAuthority === null,
    freezeAuthorityRevoked: freezeAuthority === null,
    hasTransferFeeExtension,
    hasPermanentDelegateExtension,
  };
}

/**
 * Single Solana RPC getAccountInfo(jsonParsed) call returning decimals, supply,
 * and SPL/Token-2022 authorities in 1 request (eliminating redundant getTokenSupply).
 */
export async function rpcGetMintInfo(mint: string): Promise<MintAccountInfo | null> {
  try {
    const result = await rpcPost("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }]);
    const value = result?.value;
    if (!value) return null;
    const info = value?.data?.parsed?.info;
    const decimals = info?.decimals != null ? Number(info.decimals) : null;
    const supplyRaw = info?.supply != null ? Number(info.supply) : null;
    const uiAmount =
      supplyRaw != null && decimals != null && Number.isFinite(supplyRaw)
        ? supplyRaw / 10 ** decimals
        : null;
    return {
      decimals: decimals != null && Number.isFinite(decimals) ? decimals : null,
      uiAmount,
      authorities: parseMintAuthorities(value),
    };
  } catch {
    return null;
  }
}

export async function rpcGetMintAuthorities(mint: string): Promise<MintAuthorities | null> {
  const info = await rpcGetMintInfo(mint);
  return info?.authorities ?? null;
}

export async function rpcGetTokenSupply(
  mint: string
): Promise<{ decimals: number; uiAmount: number | null; slot: number | null } | null> {
  const rpc = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  try {
    const res = await fetch(rpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenSupply", params: [mint] }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const b = await res.json();
    const v = b?.result?.value;
    if (!v || v.decimals == null) return null;
    return { decimals: Number(v.decimals), uiAmount: v.uiAmount ?? null, slot: b?.result?.context?.slot ?? null };
  } catch {
    return null;
  }
}

// --- P1 additions (append-only; rpcGetTokenSupply above is unchanged) ---

export interface LargestTokenAccount {
  address: string;
  uiAmount: number;
  amount: string;
  decimals: number;
}

/** getTokenLargestAccounts + getTokenSupply (for total supply). Null on any failure. */
export async function rpcGetTokenLargestAccounts(
  mint: string,
  limit = 10
): Promise<{ accounts: LargestTokenAccount[]; totalSupplyUi: number | null; slot: number | null } | null> {
  try {
    const [result, supply] = await Promise.all([
      rpcPost("getTokenLargestAccounts", [mint, { commitment: "confirmed" }]),
      rpcGetTokenSupply(mint),
    ]);
    if (!result || !Array.isArray(result.value)) return null;
    const accounts: LargestTokenAccount[] = result.value.slice(0, limit).map((a: any) => ({
      address: String(a.address ?? ""),
      uiAmount: Number(a.uiAmount ?? 0),
      amount: String(a.amount ?? "0"),
      decimals: Number(a.decimals ?? 0),
    }));
    return {
      accounts,
      totalSupplyUi: supply?.uiAmount ?? null,
      slot: result.context?.slot ?? null,
    };
  } catch {
    return null;
  }
}

export interface ParsedTokenAccount {
  mint: string;
  owner: string;
  tokenAmount: { amount: string; decimals: number; uiAmount: number };
}

/**
 * getTokenAccountsByOwner (jsonParsed). If `mint` is passed, a memcmp filter
 * on offset 0 (the mint field of a token account) restricts to that mint.
 * Queries classic SPL Token and Token-2022; returns null only when both fail.
 */
const TOKEN_PROGRAMS = [
  // Classic SPL Token and Token-2022. A wallet can hold either; querying only
  // the classic program silently drops Token-2022 holdings from the analysis.
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
];

export async function rpcGetTokenAccountsByOwner(
  owner: string,
  mint?: string
): Promise<ParsedTokenAccount[] | null> {
  const scan = await rpcGetTokenAccountsByOwnerScan(owner, mint);
  return scan ? scan.accounts : null;
}

export interface TokenAccountsScan {
  accounts: ParsedTokenAccount[];
  /** True when a program query returned the documented 1,000-account cap. */
  scanTruncated: boolean;
  accountCount: number;
}

/**
 * Detailed scan used by wallet analysis. The public getTokenAccountsByOwner
 * response has a 1,000-account limit per program; we surface that limit
 * instead of silently treating the first page as complete coverage.
 */
export async function rpcGetTokenAccountsByOwnerScan(
  owner: string,
  mint?: string
): Promise<TokenAccountsScan | null> {
  try {
    const config: Record<string, unknown> = { encoding: "jsonParsed", limit: 1000 };
    if (mint) config.filters = [{ memcmp: { offset: 0, bytes: mint } }];
    const results = await Promise.all(
      TOKEN_PROGRAMS.map((programId) =>
        rpcPost("getTokenAccountsByOwner", [owner, { programId }, config])
      )
    );
    const out: ParsedTokenAccount[] = [];
    let anySuccess = false;
    let scanTruncated = false;
    for (const result of results) {
      if (!result || !Array.isArray(result.value)) continue;
      anySuccess = true;
      if (result.value.length >= 1000) scanTruncated = true;
      for (const entry of result.value) {
        const info = entry?.account?.data?.parsed?.info;
        const ta = info?.tokenAmount;
        if (!info || !ta) continue;
        out.push({
          mint: String(info.mint ?? ""),
          owner: String(info.owner ?? owner),
          tokenAmount: {
            amount: String(ta.amount ?? "0"),
            decimals: Number(ta.decimals ?? 0),
            uiAmount: Number(ta.uiAmount ?? 0),
          },
        });
      }
    }
    return anySuccess ? { accounts: out, scanTruncated, accountCount: out.length } : null;
  } catch {
    return null;
  }
}
