// Jupiter Swap API v2 — QUOTE ONLY, never signing, never executing.
// Base https://api.jup.ag/swap/v2. GET /order WITHOUT `taker` returns a quote
// with transaction:null. NEVER use quote-api.jup.ag/v6 (dead host).
//
// Rate limits (verified against official docs, 2026-12): keyless 0.5 RPS /
// 30 RPM; free key 1 RPS / 60 RPM; Developer 10 RPS; Launch 50 RPS; Pro 150
// RPS. The /swap/v2/execute bucket is separate. This module serializes calls
// inside ONE runtime instance (keyless default 2.1s spacing, keyed default
// 1.1s), deduplicates identical in-flight quotes, and retries 429/5xx with
// bounded Retry-After/backoff. It does NOT coordinate separate serverless
// instances; the queue is process-local.
//
// Fee handling: the platform fee "is included in the quote and deducted
// automatically". The amount the wallet would receive is `totalOutputAmount`
// when present, else `outAmount`; outUsd uses that value and the fee is NEVER
// subtracted again.
import { USDC_MINT } from "./tokens";
import { sleep } from "./cache";

const JUP_BASE = "https://api.jup.ag/swap/v2";
const MAX_QUEUE = 50;

export class JupiterError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface JupiterQuote {
  inAmountAtomic: string;
  /** Raw `outAmount` from the quote (atomic USDC). */
  outAmountAtomic: string;
  /** Wallet-reflected amount: totalOutputAmount ?? outAmount, in USDC (6 dec).
   *  This is the amount outUsd is computed from — never outAmount minus fee. */
  outUsd: number;
  /** Jupiter's own priceImpactPct — near-zero / misleading for these quotes. */
  priceImpactPct: number | null;
  /** Total fee rate (bps) from the quote. */
  feeBps: number;
  /** Jupiter's portion of the fee (platformFee.feeBps), or null if absent. */
  platformFeeBps: number | null;
  /** Mint the platform fee is charged in, or null if absent. */
  feeMint: string | null;
  /** Which output field outUsd came from. */
  outAmountField: "totalOutputAmount" | "outAmount";
  router: string | null;
  transaction: unknown; // must be null for quote-only calls
  slippageBps: number | null;
}

export interface ParsedJupiterOrder {
  outAtomic: string;
  totalOutputAtomic: string | null;
  outAmountField: "totalOutputAmount" | "outAmount";
  priceImpactPct: number | null;
  feeBps: number;
  platformFeeBps: number | null;
  feeMint: string | null;
  router: string | null;
  transaction: unknown;
}

/**
 * Pure parser for a Jupiter /order response body. Throws JupiterError on an
 * error body or when `outAmount` is missing (the no-route case). The error
 * message keeps Jupiter's own "no route" wording when Jupiter reports it.
 */
export function parseJupiterOrder(b: any): ParsedJupiterOrder {
  const errText =
    typeof b?.error === "string"
      ? b.error
      : b?.error?.message != null
        ? String(b.error.message)
        : b?.error != null
          ? String(b.error)
          : null;
  if (errText != null) {
    throw new JupiterError(502, `Jupiter /order error: ${errText}`);
  }
  if (b == null || b.outAmount == null || String(b.outAmount) === "") {
    throw new JupiterError(
      502,
      "Jupiter /order returned no outAmount — no route for this swap"
    );
  }
  const totalOutputAtomic =
    b.totalOutputAmount != null && String(b.totalOutputAmount) !== ""
      ? String(b.totalOutputAmount)
      : null;
  const platformFee = b.platformFee ?? null;
  return {
    outAtomic: String(b.outAmount),
    totalOutputAtomic,
    outAmountField: totalOutputAtomic != null ? "totalOutputAmount" : "outAmount",
    priceImpactPct: b.priceImpactPct != null ? Number(b.priceImpactPct) : null,
    feeBps: Number(b.feeBps ?? 0),
    platformFeeBps:
      platformFee?.feeBps != null
        ? Number(platformFee.feeBps)
        : b.platformFeeBps != null
          ? Number(b.platformFeeBps)
          : null,
    feeMint:
      platformFee?.feeMint != null
        ? String(platformFee.feeMint)
        : b.feeMint != null
          ? String(b.feeMint)
          : null,
    router: b.router ?? null,
    transaction: b.transaction ?? null,
  };
}

/**
 * Pure 429-backoff helper. `resetHeaderSeconds` is the `x-ratelimit-reset`
 * header value (epoch seconds) or null. Returns a bounded wait in ms:
 * time until reset (+250ms) when the header points to the future, else
 * exponential-ish backoff 2000 * (attempt + 1). Always positive, max 15000.
 */
export function rateLimitWaitMs(resetHeaderSeconds: number | null, attempt: number): number {
  const backoff = Math.min(2000 * (attempt + 1), 15000);
  if (resetHeaderSeconds != null && Number.isFinite(resetHeaderSeconds)) {
    const wait = resetHeaderSeconds * 1000 - Date.now() + 250;
    if (wait > 0) return Math.min(wait, 15000);
  }
  return backoff;
}

/** Parse Retry-After (seconds or HTTP date) into a bounded positive wait. */
export function retryAfterMs(header: string | null, attempt: number): number {
  if (header != null) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.max(0, Math.min(seconds * 1000, 15000));
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, Math.min(date - Date.now(), 15000));
  }
  return rateLimitWaitMs(null, attempt);
}

/** Conservative process-wide spacing: keyless 0.5 RPS -> 2.1s; keyed free 1 RPS -> 1.1s. */
export function jupMinIntervalMs(): number {
  const env = Number(process.env.JUPITER_MIN_INTERVAL_MS);
  if (Number.isFinite(env) && env >= 0) return env;
  return process.env.JUPITER_API_KEY ? 1100 : 2100;
}

let queueTail: Promise<void> = Promise.resolve();
let queuePending = 0;
let lastRequestStarted = 0;

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  if (queuePending >= MAX_QUEUE) {
    return Promise.reject(new JupiterError(429, "Jupiter local request queue is full; retry later"));
  }
  queuePending++;
  const run = queueTail.then(async () => {
    const wait = Math.max(0, jupMinIntervalMs() - (Date.now() - lastRequestStarted));
    if (wait > 0) await sleep(wait);
    lastRequestStarted = Date.now();
    return fn();
  });
  queueTail = run.then(
    () => undefined,
    () => undefined
  );
  queueTail.then(() => {
    queuePending--;
  });
  return run;
}

const inflight = new Map<string, Promise<JupiterQuote>>();

async function jupQuoteOnce(
  inputMint: string,
  amountAtomic: bigint,
  slippageBps: number
): Promise<JupiterQuote> {
  const qs = new URLSearchParams({
    inputMint,
    outputMint: USDC_MINT,
    amount: amountAtomic.toString(),
    slippageBps: String(slippageBps),
  });
  const url = `${JUP_BASE}/order?${qs.toString()}`;
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res: Response;
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      const apiKey = process.env.JUPITER_API_KEY;
      if (apiKey) headers["x-api-key"] = apiKey;
      res = await fetch(url, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (attempt < 2) {
        await sleep(rateLimitWaitMs(null, attempt));
        continue;
      }
      throw new JupiterError(503, `Jupiter network/timeout error: ${message.slice(0, 160)}`);
    }
    lastStatus = res.status;
    if (res.status === 429) {
      const retryAfter = res.headers.get("retry-after");
      const resetHeader = res.headers.get("x-ratelimit-reset");
      const resetSeconds = resetHeader != null ? Number(resetHeader) : null;
      const wait = retryAfter != null
        ? retryAfterMs(retryAfter, attempt)
        : rateLimitWaitMs(Number.isFinite(resetSeconds) ? resetSeconds : null, attempt);
      if (attempt < 2) {
        await sleep(wait);
        continue;
      }
      throw new JupiterError(429, "Jupiter rate-limited after bounded retries");
    }
    if (res.status >= 500) {
      if (attempt < 2) {
        await sleep(rateLimitWaitMs(null, attempt));
        continue;
      }
      throw new JupiterError(res.status, `Jupiter /order failed (HTTP ${res.status}) after retries`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new JupiterError(res.status, `Jupiter /order failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
    }
    const b = await res.json();
    const p = parseJupiterOrder(b);
    const effectiveAtomic = p.totalOutputAtomic ?? p.outAtomic;
    return {
      inAmountAtomic: String(b.inAmount ?? amountAtomic.toString()),
      outAmountAtomic: p.outAtomic,
      outUsd: Number(effectiveAtomic) / 1e6, // USDC 6 decimals
      priceImpactPct: p.priceImpactPct,
      feeBps: p.feeBps,
      platformFeeBps: p.platformFeeBps,
      feeMint: p.feeMint,
      outAmountField: p.outAmountField,
      router: p.router,
      transaction: p.transaction,
      slippageBps: b.slippageBps != null ? Number(b.slippageBps) : null,
    };
  }
  throw new JupiterError(lastStatus || 429, "Jupiter request failed");
}

/** Quote-only order. Deduplicated in-flight + serialized per process. */
export async function jupQuote(
  inputMint: string,
  amountAtomic: bigint,
  slippageBps = 50
): Promise<JupiterQuote> {
  const key = `${inputMint}:${amountAtomic.toString()}:${slippageBps}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const request = enqueue(() => jupQuoteOnce(inputMint, amountAtomic, slippageBps)).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, request);
  return request;
}
