// Regression tests for the P0 correctness fixes — the failure modes that
// must never come back. Pure functions only (no network).
// Run: npm test   (node --test, built-in runner; no extra dependencies)
import test from "node:test";
import assert from "node:assert/strict";
import {
  executionShortfallPct,
  isStale,
  usdToAtomic,
  poolOnlyEstimate,
  ladderBracket,
  resolveDecimals,
} from "../lib/math.ts";
import { register } from "node:module";
// lib/jupiter.ts uses extensionless relative imports (Next.js style), which
// Node's type stripping cannot resolve — register the test-only resolve hook
// first, then import it dynamically.
register("./resolve-ts-hooks.mjs", import.meta.url);
const { parseJupiterOrder, rateLimitWaitMs, retryAfterMs, jupMinIntervalMs, JupiterError } = await import("../lib/jupiter.ts");
const { dexFromRelationships } = await import("../lib/coingecko.ts");

test("regression: stale prices are detected (60s TTL)", () => {
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  assert.equal(isStale(tenMinAgo, 60000), true);
  assert.equal(isStale(new Date().toISOString(), 60000), false);
});

test("regression: a quote above the reference size is a price improvement, not an error", () => {
  // Jupiter's routed price can beat the CoinGecko spot used to size the trade.
  // Shortfall is negative; that is a gain and must never be treated as a failure.
  assert.equal(executionShortfallPct(1010, 1000), -1);
  assert.ok(executionShortfallPct(1000.6, 1000) < 0);
});

test("regression: missing data fails safe instead of fabricating a number", () => {
  // No usable price: sizing throws rather than producing an amount.
  assert.throws(() => usdToAtomic(1000, 0, 9));
  assert.throws(() => usdToAtomic(1000, -1, 9));
  // No usable reserve: model estimate is null, not a made-up number.
  assert.equal(poolOnlyEstimate(1000, 0), null);
  assert.equal(poolOnlyEstimate(1000, -5), null);
  // Too few probes: ladder estimate is null, never interpolated from one point.
  assert.equal(ladderBracket([], 1).estimateUsd, null);
  assert.equal(ladderBracket([{ sizeUsd: 250, shortfallPct: 0.1 }], 1).estimateUsd, null);
});

test("regression: no-route quotes throw JupiterError with 'no route' wording", () => {
  assert.throws(
    () => parseJupiterOrder({ error: "No route found for this swap" }),
    (e: unknown) => {
      assert.ok(e instanceof JupiterError);
      assert.ok((e as Error).message.toLowerCase().includes("no route"));
      return true;
    }
  );
  // Missing outAmount with no error body at all is also a no-route failure.
  assert.throws(
    () => parseJupiterOrder({ inAmount: "1000", priceImpactPct: 0 }),
    (e: unknown) => {
      assert.ok(e instanceof JupiterError);
      assert.ok((e as Error).message.toLowerCase().includes("no route"));
      return true;
    }
  );
});

test("regression: parseJupiterOrder prefers totalOutputAmount (wallet-reflected)", () => {
  const p = parseJupiterOrder({
    inAmount: "1000000000",
    outAmount: "1000000000",
    totalOutputAmount: "998000000",
    feeBps: 10,
    platformFee: { feeBps: 10, feeMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
    priceImpactPct: 0.01,
    router: "Jupiter Aggregator",
    transaction: null,
  });
  assert.equal(p.outAmountField, "totalOutputAmount");
  assert.equal(p.totalOutputAtomic, "998000000");
  assert.equal(p.outAtomic, "1000000000");
  assert.equal(p.platformFeeBps, 10);
  assert.equal(p.feeMint, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  const fallback = parseJupiterOrder({ outAmount: "500", feeBps: 0, transaction: null });
  assert.equal(fallback.outAmountField, "outAmount");
  assert.equal(fallback.totalOutputAtomic, null);
});

test("regression: rate-limit wait is bounded, positive, and respects the reset header", () => {
  // No header: backoff 2000ms on first attempt, capped at 15000.
  assert.equal(rateLimitWaitMs(null, 0), 2000);
  assert.equal(rateLimitWaitMs(null, 100), 15000);
  assert.ok(rateLimitWaitMs(null, 2) > 0 && rateLimitWaitMs(null, 2) <= 15000);
  // Reset header ~10s in the future: wait tracks it (within tolerance).
  const resetIn10s = Math.floor(Date.now() / 1000) + 10;
  const wait = rateLimitWaitMs(resetIn10s, 0);
  assert.ok(wait > 5000 && wait <= 15000, `wait=${wait}`);
  // Reset header far in the future: capped at 15000.
  assert.equal(rateLimitWaitMs(Math.floor(Date.now() / 1000) + 3600, 0), 15000);
  // Reset header in the past: falls back to backoff, still positive and bounded.
  const past = rateLimitWaitMs(Math.floor(Date.now() / 1000) - 100, 0);
  assert.ok(past > 0 && past <= 15000);
});

test("regression: Retry-After is parsed, bounded, and falls back to backoff", () => {
  assert.equal(retryAfterMs("2", 0), 2000);
  assert.equal(retryAfterMs("3600", 0), 15000);
  assert.equal(retryAfterMs("not-a-date", 0), 2000);
  const future = new Date(Date.now() + 4000).toUTCString();
  assert.ok(retryAfterMs(future, 0) > 1000 && retryAfterMs(future, 0) <= 15000);
});

test("regression: Jupiter spacing is process-local, conservative, and configurable", () => {
  const oldKey = process.env.JUPITER_API_KEY;
  const oldInterval = process.env.JUPITER_MIN_INTERVAL_MS;
  delete process.env.JUPITER_API_KEY;
  delete process.env.JUPITER_MIN_INTERVAL_MS;
  assert.equal(jupMinIntervalMs(), 2100); // keyless 0.5 RPS
  process.env.JUPITER_API_KEY = "test-key";
  assert.equal(jupMinIntervalMs(), 1100); // keyed free 1 RPS
  process.env.JUPITER_MIN_INTERVAL_MS = "0";
  assert.equal(jupMinIntervalMs(), 0);
  if (oldKey === undefined) delete process.env.JUPITER_API_KEY; else process.env.JUPITER_API_KEY = oldKey;
  if (oldInterval === undefined) delete process.env.JUPITER_MIN_INTERVAL_MS; else process.env.JUPITER_MIN_INTERVAL_MS = oldInterval;
});

test("regression: DEX is read from JSON:API relationships, not a missing attribute", () => {
  assert.equal(dexFromRelationships({ dex: { data: { id: "orca", type: "dex" } } }), "orca");
  assert.equal(dexFromRelationships({ dex: { data: { id: "solana_raydium" } } }), "raydium");
  assert.equal(dexFromRelationships({}), null);
  assert.equal(dexFromRelationships(null), null);
});

test("regression: inconsistent decimals are a conflict, never silently resolved", () => {
  // CoinGecko 9 vs Solana RPC 5: conflict.
  const conflict = resolveDecimals(9, 5, 9);
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.match, false);
  // Equal sources: match, no conflict.
  const match = resolveDecimals(9, 9, 9);
  assert.equal(match.conflict, false);
  assert.equal(match.match, true);
  // One side missing: no conflict (nothing to contradict).
  assert.equal(resolveDecimals(9, null, 9).conflict, false);
  assert.equal(resolveDecimals(null, 5, 9).conflict, false);
});
