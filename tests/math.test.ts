// Unit tests for lib/math.ts — pure functions only.
// Run: npm test   (node --test, built-in runner; no extra dependencies)
import test from "node:test";
import assert from "node:assert/strict";
import {
  usdToAtomic,
  atomicToTokens,
  usdcAtomicToUsd,
  executionShortfallPct,
  feeUsd,
  netProceeds,
  effectivePrice,
  poolOnlyEstimate,
  ladderBracket,
  resolveDecimals,
  isStale,
} from "../lib/math.ts";

test("usdToAtomic: STONK $1000 at $0.04830885591, 9 decimals", () => {
  const atomic = usdToAtomic(1000, 0.04830885591, 9);
  // 1000 / 0.04830885591 * 1e9 ≈ 2.0700138e13
  assert.equal(atomic, 20700138332048n);
});

test("usdToAtomic: BONK $1000 at $0.000001939382062, 5 decimals", () => {
  const atomic = usdToAtomic(1000, 0.000001939382062, 5);
  assert.equal(atomic, 51562815785185n);
});

test("usdToAtomic: rejects bad inputs", () => {
  assert.throws(() => usdToAtomic(0, 1, 9));
  assert.throws(() => usdToAtomic(100, 0, 9));
  assert.throws(() => usdToAtomic(100, 1, -1));
  assert.throws(() => usdToAtomic(100, 1, 19));
});

test("atomicToTokens round-trips usdToAtomic", () => {
  const atomic = usdToAtomic(10000, 0.2122105091, 6); // JUP
  const tokens = atomicToTokens(atomic, 6);
  assert.ok(Math.abs(tokens - 10000 / 0.2122105091) < 1e-6);
});

test("usdcAtomicToUsd: 6 decimals", () => {
  assert.equal(usdcAtomicToUsd(998003337), 998.003337);
  assert.equal(usdcAtomicToUsd(0), 0);
});

test("executionShortfallPct: positive = cost, negative = price improvement", () => {
  // $1000 -> $998.00 is a +0.20% shortfall (cost).
  assert.ok(Math.abs(executionShortfallPct(998.0, 1000) - 0.2) < 1e-9);
  // Live STONK quotes (2026-12-07): $1000 -> $998.00, $10000 -> $9916.57, $50000 -> $48218.03
  assert.ok(Math.abs(executionShortfallPct(998.003337, 1000) - 0.1996663) < 1e-4);
  assert.ok(Math.abs(executionShortfallPct(9916.573411, 10000) - 0.83426589) < 1e-4);
  assert.ok(Math.abs(executionShortfallPct(48218.034166, 50000) - 3.563931668) < 1e-4);
  // Quote beats spot: $1000 -> $1010 is a -1.00% shortfall (improvement, not an error).
  assert.equal(executionShortfallPct(1010, 1000), -1);
  assert.equal(executionShortfallPct(1000, 1000), 0);
  assert.throws(() => executionShortfallPct(100, 0));
});

test("executionShortfallPct is monotonic increasing in the live STONK data", () => {
  const shortfalls = [1000, 10000, 50000].map((s, i) =>
    executionShortfallPct([998.003337, 9916.573411, 48218.034166][i], s)
  );
  assert.ok(shortfalls[0] < shortfalls[1] && shortfalls[1] < shortfalls[2]); // cost grows with size
});

test("feeUsd: 10 bps on $10000 = $10 (informational only, never subtracted)", () => {
  assert.equal(feeUsd(10000, 10), 10);
  assert.equal(feeUsd(50000, 10), 50);
  assert.equal(feeUsd(1000, 0), 0);
  // Net proceeds are the quoted outUsd as-is, not outUsd minus fee.
  assert.equal(netProceeds(998.003337), 998.003337);
});

test("effectivePrice: outUsd / tokensSold", () => {
  const tokens = atomicToTokens(usdToAtomic(1000, 0.04830885591, 9), 9);
  const eff = effectivePrice(998.003337, tokens);
  assert.ok(eff < 0.04830885591); // effective price below spot after shortfall
  assert.ok(Math.abs(eff - 998.003337 / tokens) < 1e-12);
  assert.throws(() => effectivePrice(100, 0));
});

test("poolOnlyEstimate: x*y=k, impact = 2*size/reserve", () => {
  const est = poolOnlyEstimate(1000, 787833);
  assert.ok(est !== null);
  // impact = 2*1000/787833 = 0.2538...%
  assert.ok(Math.abs(est!.impactPct - 0.253866) < 0.001);
  assert.ok(Math.abs(est!.outUsd - 1000 * (1 - 0.00253866)) < 0.01);
  // $50k into the same pool: impact ≈ 12.69%
  const big = poolOnlyEstimate(50000, 787833);
  assert.ok(big !== null && Math.abs(big!.impactPct - 12.6933) < 0.01);
  // Trade >= half the reserve: model breaks down
  assert.equal(poolOnlyEstimate(500000, 787833), null);
  assert.equal(poolOnlyEstimate(1000, 0), null);
});

const LIVE_PROBES = [
  { sizeUsd: 250, shortfallPct: 0.05 },
  { sizeUsd: 1000, shortfallPct: 0.2 },
  { sizeUsd: 2500, shortfallPct: 0.45 },
  { sizeUsd: 10000, shortfallPct: 0.83 },
  { sizeUsd: 25000, shortfallPct: 1.9 },
  { sizeUsd: 50000, shortfallPct: 3.56 },
];

test("ladderBracket: log-interpolates between bracketing probes", () => {
  const at1 = ladderBracket(LIVE_PROBES, 1);
  assert.ok(at1.estimateUsd !== null && at1.estimateUsd > 10000 && at1.estimateUsd < 25000);
  assert.equal(at1.capped, false);
  assert.equal(at1.lower?.sizeUsd, 10000);
  assert.equal(at1.upper?.sizeUsd, 25000);
  const at2 = ladderBracket(LIVE_PROBES, 2);
  assert.ok(at2.estimateUsd !== null && at2.estimateUsd > 25000 && at2.estimateUsd < 50000);
});

test("ladderBracket: capped when the largest probe still satisfies the threshold", () => {
  const at5 = ladderBracket(LIVE_PROBES, 5);
  assert.equal(at5.estimateUsd, null);
  assert.equal(at5.capped, true);
  assert.equal(at5.lower?.sizeUsd, 50000); // largest probe = lower bound ("at least")
  assert.equal(at5.upper, null);
});

test("ladderBracket: below-minimum when the smallest probe already exceeds the threshold", () => {
  const b = ladderBracket([{ sizeUsd: 100, shortfallPct: 3 }], 1);
  assert.equal(b.estimateUsd, null);
  assert.equal(b.lower, null);
  assert.equal(b.capped, false);
  assert.equal(b.upper?.sizeUsd, 100);
});

test("ladderBracket: single probe never yields an estimate", () => {
  // Single probe under the threshold: capped, no estimate.
  const capped = ladderBracket([{ sizeUsd: 100, shortfallPct: 0.1 }], 1);
  assert.equal(capped.estimateUsd, null);
  assert.equal(capped.capped, true);
  // Empty probes: no bracket at all.
  const empty = ladderBracket([], 1);
  assert.equal(empty.estimateUsd, null);
  assert.equal(empty.lower, null);
  assert.equal(empty.upper, null);
  assert.equal(empty.capped, false);
});

test("resolveDecimals: conflict, match, and precedence", () => {
  // CoinGecko 9 vs RPC 5: conflict, no match.
  const conflict = resolveDecimals(9, 5, 9);
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.match, false);
  assert.equal(conflict.decimals, 9); // precedence: CoinGecko first (value reported, not trusted on conflict)
  // Equal sources: match, no conflict.
  const match = resolveDecimals(9, 9, 9);
  assert.equal(match.conflict, false);
  assert.equal(match.match, true);
  assert.equal(match.decimals, 9);
  // One side missing: no conflict, match unknown.
  const oneSide = resolveDecimals(9, null, 9);
  assert.equal(oneSide.conflict, false);
  assert.equal(oneSide.match, null);
  assert.equal(oneSide.decimals, 9);
  // Fallback chain: RPC when CoinGecko missing, known when both missing.
  assert.equal(resolveDecimals(null, 5, 9).decimals, 5);
  assert.equal(resolveDecimals(null, null, 9).decimals, 9);
  assert.deepEqual(resolveDecimals(null, null, null), { decimals: null, match: null, conflict: false });
});

test("isStale: 60s default TTL", () => {
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  assert.equal(isStale(tenMinAgo), true);
  assert.equal(isStale(tenMinAgo, 60 * 60 * 1000), false); // 1h TTL: fresh
  assert.equal(isStale(new Date().toISOString()), false);
  assert.equal(isStale(new Date(Date.now() - 61 * 1000).toISOString()), true);
  assert.equal(isStale("not-a-date"), true); // unparseable: stale, never trusted fresh
});
