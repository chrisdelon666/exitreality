import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./resolve-ts-hooks.mjs", import.meta.url);
const {
  computePoolFragility,
  computeExitIntelligence,
  computeMarketRegime,
  interpolateProbeShortfall,
} = await import("../lib/fragility.ts");

test("fragility: multi-pool dispersion, HHI, DEX breakdown, and unlocked pull exposure", () => {
  const pools = [
    { id: "solana_p1", address: "p1", name: "STONK / SOL", dex: "orca", reserveUsd: 800_000, volume24hUsd: 1_000_000, priceChange24hPct: null, poolCreatedAt: null, lockedLiquidityPct: 0.0013, fdvUsd: null, marketCapUsd: null, txns24h: null },
    { id: "solana_p2", address: "p2", name: "STONK / SOL", dex: "meteora", reserveUsd: 600_000, volume24hUsd: 900_000, priceChange24hPct: null, poolCreatedAt: null, lockedLiquidityPct: null, fdvUsd: null, marketCapUsd: null, txns24h: null },
    { id: "solana_p3", address: "p3", name: "STONK / USDC", dex: "raydium-clmm", reserveUsd: 600_000, volume24hUsd: 300_000, priceChange24hPct: null, poolCreatedAt: null, lockedLiquidityPct: null, fdvUsd: null, marketCapUsd: null, txns24h: null },
  ];
  const f = computePoolFragility(pools, 0.0013);
  assert.equal(f.poolCount, 3);
  assert.equal(f.dexCount, 3);
  assert.equal(f.totalTrackedReserveUsd, 2_000_000);
  assert.equal(f.topPoolSharePct, 40);
  assert.equal(f.poolHhi, 3400); // 40^2 + 30^2 + 30^2 = 1600 + 900 + 900 = 3400
  assert.equal(f.dispersionLabel, "multi-pool distributed");
  assert.equal(f.topPoolPullStress.effectivelyUnlocked, true);
  assert.equal(f.topPoolPullStress.remainingTrackedReserveUsd, 1_200_000);
  assert.equal(f.topPoolPullStress.pctTrackedLiquidityLost, 40);
  assert.equal(f.volumeToReserveRatio, 1.1);
});

test("fragility: single-pool dominant token produces HHI 10000 and 100% pull risk", () => {
  const pools = [
    { id: "solana_p1", address: "p1", name: "MEME / SOL", dex: "pumpswap", reserveUsd: 50_000, volume24hUsd: 25_000, priceChange24hPct: null, poolCreatedAt: null, lockedLiquidityPct: 0, fdvUsd: null, marketCapUsd: null, txns24h: null },
  ];
  const f = computePoolFragility(pools, 0);
  assert.equal(f.poolHhi, 10000);
  assert.equal(f.dispersionLabel, "single-pool dominant");
  assert.equal(f.topPoolPullStress.effectivelyUnlocked, true);
  assert.equal(f.topPoolPullStress.remainingTrackedReserveUsd, 0);
});

test("fragility: empty pools fail safe with nulls and unavailable label", () => {
  const f = computePoolFragility([], null);
  assert.equal(f.dispersionLabel, "unavailable");
  assert.equal(f.poolHhi, null);
  assert.equal(f.topPoolSharePct, null);
});

test("exit intelligence: computes Paper-to-Exit multiple, capped upper bound, and routing multiplier", () => {
  const ladder = [
    { thresholdPct: 1, sizeUsd: 15_000, kind: "verified" as const, basis: "", maxTestedUsd: 200_000, probesUsed: 8, verifiedAtUsd: 15_000 },
    { thresholdPct: 2, sizeUsd: 40_000, kind: "verified" as const, basis: "", maxTestedUsd: 200_000, probesUsed: 8, verifiedAtUsd: 40_000 },
    { thresholdPct: 5, sizeUsd: 100_000, kind: "verified" as const, basis: "", maxTestedUsd: 200_000, probesUsed: 8, verifiedAtUsd: 100_000 },
    { thresholdPct: 10, sizeUsd: 200_000, kind: "capped" as const, basis: "", maxTestedUsd: 200_000, probesUsed: 8, verifiedAtUsd: null },
  ];
  const rows = [
    {
      sizeUsd: 50_000, inAmountAtomic: "1", tokensSold: 1000, outUsd: 48_800, feeBps: 10, feeUsd: 50,
      executionShortfallPct: 2.4, jupiterPriceImpactPct: 0.01, router: "metis", effectivePriceUsd: 48.8,
      poolOnly: { outUsd: 43_600, impactPct: 12.8 }, platformFeeBps: 10, feeMint: null,
      outAmountField: "totalOutputAmount" as const, referencePriceUsd: 50,
    },
  ];
  const intel = computeExitIntelligence(36_000_000, ladder, rows, 781_250);
  assert.equal(intel.paperToExitMultiple, 360);
  assert.equal(intel.paperToExitIsUpperBound, false);
  assert.ok(Math.abs((intel.exitableFdvPct5 ?? 0) - (100_000 / 36_000_000) * 100) < 1e-6);
  assert.ok(Math.abs((intel.routingAt50k?.depthMultiplier ?? 0) - 12.8 / 2.4) < 1e-6);
  assert.equal(intel.routingAt50k?.usdcDeltaVsPoolOnly, 5200);

  // Capped <=5% tier preserves upper-bound flag (never claims exact multiple)
  const cappedLadder = ladder.map((l) => (l.thresholdPct === 5 ? { ...l, sizeUsd: 200_000, kind: "capped" as const } : l));
  const cappedIntel = computeExitIntelligence(200_000_000, cappedLadder, rows, 781_250);
  assert.equal(cappedIntel.paperToExitMultiple, 1000);
  assert.equal(cappedIntel.paperToExitIsUpperBound, true);
});

test("market regime: computes 7d high/low/drawdown and realized volatility accurately", () => {
  const candles = Array.from({ length: 24 }, (_, i) => {
    const c = 1.0 * Math.pow(i % 2 === 0 ? 1.02 : 0.99, 1) * (i === 10 ? 1.1 : 1.0);
    return { t: 1_700_000_000 + i * 3600, o: c, h: c * 1.01, l: c * 0.99, c, v: 1000 };
  });
  const r = computeMarketRegime(candles);
  assert.equal(r.candleCount, 24);
  assert.ok(r.highUsd != null && r.lowUsd != null && r.highUsd > r.lowUsd);
  assert.ok(r.drawdownFromHighPct != null && r.drawdownFromHighPct <= 0);
  assert.ok(r.realizedHourlyVolPct != null && r.realizedHourlyVolPct > 0);
  assert.ok(r.dailyScaledVolPct != null && r.dailyScaledVolPct > r.realizedHourlyVolPct);
  assert.equal(r.totalVolumeWindowUsd, 24_000);
});

test("interpolateProbeShortfall: brackets in log-size space and clamps cleanly", () => {
  const probes = [
    { sizeUsd: 1000, executionShortfallPct: 0.5 },
    { sizeUsd: 10000, executionShortfallPct: 1.5 },
    { sizeUsd: 100000, executionShortfallPct: 4.5 },
  ];
  // Geometric midpoint of 1000 and 10000 is ~3162.28 -> shortfall should be 1.0
  const mid = interpolateProbeShortfall(probes, Math.sqrt(1000 * 10000));
  assert.ok(mid && mid.clamped === "bracketed");
  assert.ok(Math.abs(mid.shortfallPct - 1.0) < 1e-6);

  const low = interpolateProbeShortfall(probes, 250);
  assert.equal(low?.clamped, "below-min");
  assert.equal(low?.shortfallPct, 0.5);

  const hi = interpolateProbeShortfall(probes, 250000);
  assert.equal(hi?.clamped, "above-max");
  assert.equal(hi?.shortfallPct, 4.5);
});
