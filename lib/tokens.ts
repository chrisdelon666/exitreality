// Known Solana tokens for the MVP vertical slice.
// Decimals are cross-checked live against CoinGecko + Solana RPC on every
// /api/analyze call; the values here are only defaults / selector metadata.
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;

export interface KnownToken {
  symbol: string;
  name: string;
  mint: string;
  decimals: number;
}

export const KNOWN_TOKENS: KnownToken[] = [
  {
    symbol: "STONK",
    name: "STONK",
    mint: "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx",
    decimals: 9,
  },
  {
    symbol: "BONK",
    name: "Bonk",
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    decimals: 5,
  },
  {
    symbol: "JUP",
    name: "Jupiter",
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    decimals: 6,
  },
];

export const SOLANA_RWA_TOKENS: KnownToken[] = [
  {
    symbol: "SPYx",
    name: "SP500 xStock (RWA)",
    mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
    decimals: 8,
  },
  {
    symbol: "NVDAx",
    name: "NVIDIA xStock (RWA)",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    decimals: 8,
  },
  {
    symbol: "TSLAx",
    name: "Tesla xStock (RWA)",
    mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    decimals: 8,
  },
  {
    symbol: "AAPLx",
    name: "Apple xStock (RWA)",
    mint: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",
    decimals: 8,
  },
];

export const DEFAULT_MINT = KNOWN_TOKENS[0].mint;

export function knownToken(mint: string): KnownToken | undefined {
  return KNOWN_TOKENS.find((t) => t.mint === mint) ?? SOLANA_RWA_TOKENS.find((t) => t.mint === mint);
}

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Pure base58 decode to bytes. Returns null on any invalid character. */
export function base58Decode(s: string): Uint8Array | null {
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  const bytes: number[] = [];
  for (let i = zeros; i < s.length; i++) {
    const idx = BASE58_ALPHABET.indexOf(s[i]);
    if (idx < 0) return null;
    let carry = idx;
    for (let j = 0; j < bytes.length; j++) {
      carry += 58 * bytes[j];
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i];
  return out;
}

/** A valid Solana address: base58, 32-44 chars, decodes to exactly 32 bytes. */
export function isValidSolanaAddress(addr: string): boolean {
  if (typeof addr !== "string") return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) return false;
  const decoded = base58Decode(addr);
  return decoded !== null && decoded.length === 32;
}

export function isValidMint(mint: string): boolean {
  // A mint is a 32-byte Solana address, not merely a 32-44 character string.
  // A 44-character base58 string can decode to 33 bytes and must be rejected
  // before it reaches CoinGecko or Jupiter.
  return isValidSolanaAddress(mint);
}

/** CoinGecko pool ids arrive as `solana_<address>`; the /pools/{pool} and
 *  /pools/{pool}/trades endpoints need the raw address (verified live). */
export function rawPoolAddress(poolId: string): string {
  return poolId.replace(/^solana_/, "");
}
