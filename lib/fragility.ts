// Pure quantitative liquidity-fragility, exit-capacity intelligence, and
// market-regime math. Zero I/O, zero fabrication — unavailable inputs return
// null, and capped ladder bounds are explicitly preserved as bounds.

import type { CgOhlcvPoint, CgPool } from "./coingecko";
import type { ExitRow, LadderEntry } from "./exit";
import { poolOnlyEstimate } from "./math";

export interface DexVenueShare {
  dex: string;
  poolCount: number;
  reserveUsd: number;
  sharePct: number;
  volume24hUsd: number;
}

export interface PoolFragilitySummary {
  poolCount: number;
  dexCount: number;
  totalTrackedReserveUsd: number;
  totalTrackedVolume24hUsd: number;
  topPoolReserveUsd: number | null;
  topPoolSharePct: number | null;
  /** Herfindahl-Hirschman Index across tracked pools (0-10000; 10000 = single pool). */
  poolHhi: number | null;
  /** Descriptive dispersion classification strictly from observed pool shares. */
  dispersionLabel: "single-pool dominant" | "concentrated" | "multi-pool distributed" | "unavailable";
  /** 24h volume divided by total tracked pool reserve. */
  volumeToReserveRatio: number | null;
  dexBreakdown: DexVenueShare[];
  /** Factual stress calculation when top pool locked liquidity < 1%. */
  topPoolPullStress: {
    lockedLiquidityPct: number | null;
    effectivelyUnlocked: boolean;
    reserveRemovedUsd: number | null;
    remainingTrackedReserveUsd: number | null;
    pctTrackedLiquidityLost: number | null;
  };
}

export interface ExitIntelligenceSummary {
  fdvUsd: number | null;
  exitCapacity5PctUsd: number | null;
  exitCapacity5PctKind: LadderEntry["kind"] | null;
  /** FDV / (<=5% exit capacity). When capacity is capped ("at least"), this is an UPPER bound (<= Nx). */
  paperToExitMultiple: number | null;
  paperToExitIsUpperBound: boolean;
  /** (<=5% exit capacity) / FDV * 100. When capacity is capped, this is a LOWER bound (>= X%). */
  exitableFdvPct5: number | null;
  /** Comparison of $50k single-pool x*y=k model impact vs live routed Jupiter shortfall. */
  routingAt50k: {
    sizeUsd: number;
    routedShortfallPct: number;
    poolOnlyImpactPct: number | null;
    /** poolOnlyImpact / routedShortfall when both > 0. >1 means multi-pool routing beats top pool. */
    depthMultiplier: number | null;
    /** Extra USDC preserved by multi-pool routing vs top-pool x*y=k model (can be negative). */
    usdcDeltaVsPoolOnly: number | null;
  } | null;
}

export interface MarketRegimeSummary {
  candleCount: number;
  windowHours: number;
  highUsd: number | null;
  lowUsd: number | null;
  lastCloseUsd: number | null;
  /** % drop from window high to latest close (<= 0, or 0 at high). */
  drawdownFromHighPct: number | null;
  /** Sample std dev of hourly log returns in %. */
  realizedHourlyVolPct: number | null;
  /** Daily-scaled volatility: hourlyVol * sqrt(24), in %. */
  dailyScaledVolPct: number | null;
  totalVolumeWindowUsd: number | null;
  regimeLabel: "calm" | "active" | "high-volatility" | "unavailable";
}

export function computePoolFragility(
  pools: CgPool[],
  topPoolLockedPct: number | null | undefined
): PoolFragilitySummary {
  const validPools = pools.filter((p) => p.reserveUsd != null && p.reserveUsd > 0);
  if (validPools.length === 0) {
    return {
      poolCount: pools.length,
      dexCount: 0,
      totalTrackedReserveUsd: 0,
      totalTrackedVolume24hUsd: 0,
      topPoolReserveUsd: null,
      topPoolSharePct: null,
      poolHhi: null,
      dispersionLabel: "unavailable",
      volumeToReserveRatio: null,
      dexBreakdown: [],
      topPoolPullStress: {
        lockedLiquidityPct: topPoolLockedPct ?? null,
        effectivelyUnlocked: topPoolLockedPct != null && topPoolLockedPct < 1,
        reserveRemovedUsd: null,
        remainingTrackedReserveUsd: null,
        pctTrackedLiquidityLost: null,
      },
    };
  }

  const totalRes = validPools.reduce((acc, p) => acc + (p.reserveUsd ?? 0), 0);
  const totalVol = validPools.reduce((acc, p) => acc + Math.max(0, p.volume24hUsd ?? 0), 0);
  // Top pool is pool[0] from CoinGecko (sorted by relevance/reserve); fall back to max reserve.
  const topRes = validPools[0].reserveUsd ?? 0;
  const topShare = totalRes > 0 ? (topRes / totalRes) * 100 : null;

  const poolHhi =
    totalRes > 0
      ? Math.round(
          validPools.reduce((acc, p) => {
            const pct = ((p.reserveUsd ?? 0) / totalRes) * 100;
            return acc + pct * pct;
          }, 0)
        )
      : null;

  const dexMap = new Map<string, { poolCount: number; reserveUsd: number; volume24hUsd: number }>();
  for (const p of validPools) {
    const dex = (p.dex || "other").toLowerCase();
    const cur = dexMap.get(dex) ?? { poolCount: 0, reserveUsd: 0, volume24hUsd: 0 };
    cur.poolCount += 1;
    cur.reserveUsd += p.reserveUsd ?? 0;
    cur.volume24hUsd += Math.max(0, p.volume24hUsd ?? 0);
    dexMap.set(dex, cur);
  }
  const dexBreakdown: DexVenueShare[] = [...dexMap.entries()]
    .map(([dex, v]) => ({
      dex,
      poolCount: v.poolCount,
      reserveUsd: v.reserveUsd,
      sharePct: totalRes > 0 ? (v.reserveUsd / totalRes) * 100 : 0,
      volume24hUsd: v.volume24hUsd,
    }))
    .sort((a, b) => b.reserveUsd - a.reserveUsd);

  const dispersionLabel: PoolFragilitySummary["dispersionLabel"] =
    topShare == null
      ? "unavailable"
      : topShare >= 80
      ? "single-pool dominant"
      : topShare >= 50
      ? "concentrated"
      : "multi-pool distributed";

  const remaining = Math.max(0, totalRes - topRes);

  return {
    poolCount: validPools.length,
    dexCount: dexBreakdown.length,
    totalTrackedReserveUsd: totalRes,
    totalTrackedVolume24hUsd: totalVol,
    topPoolReserveUsd: topRes,
    topPoolSharePct: topShare,
    poolHhi,
    dispersionLabel,
    volumeToReserveRatio: totalRes > 0 ? totalVol / totalRes : null,
    dexBreakdown,
    topPoolPullStress: {
      lockedLiquidityPct: topPoolLockedPct ?? null,
      effectivelyUnlocked: topPoolLockedPct != null && topPoolLockedPct < 1,
      reserveRemovedUsd: topRes,
      remainingTrackedReserveUsd: remaining,
      pctTrackedLiquidityLost: topShare,
    },
  };
}

export function computeExitIntelligence(
  fdvUsd: number | null | undefined,
  ladder: Pick<LadderEntry, "thresholdPct" | "sizeUsd" | "kind">[],
  rows: Pick<ExitRow, "sizeUsd" | "outUsd" | "executionShortfallPct" | "poolOnly">[],
  topPoolReserveUsd: number | null | undefined
): ExitIntelligenceSummary {
  const fdv = fdvUsd != null && Number.isFinite(fdvUsd) && fdvUsd > 0 ? fdvUsd : null;
  const l5 = ladder.find((l) => l.thresholdPct === 5) ?? null;
  const cap5 = l5?.sizeUsd != null && l5.sizeUsd > 0 ? l5.sizeUsd : null;
  const isCapped = l5?.kind === "capped";

  const paperToExitMultiple = fdv != null && cap5 != null ? fdv / cap5 : null;
  const exitableFdvPct5 = fdv != null && cap5 != null ? (cap5 / fdv) * 100 : null;

  const row50k = rows.find((r) => r.sizeUsd === 50000) ?? rows[rows.length - 1] ?? null;
  let routingAt50k: ExitIntelligenceSummary["routingAt50k"] = null;
  if (row50k) {
    const poolModel =
      row50k.poolOnly ??
      (topPoolReserveUsd != null && topPoolReserveUsd > 0
        ? poolOnlyEstimate(row50k.sizeUsd, topPoolReserveUsd)
        : null);
    const depthMultiplier =
      poolModel != null && poolModel.impactPct > 0 && row50k.executionShortfallPct > 0
        ? poolModel.impactPct / row50k.executionShortfallPct
        : null;
    const usdcDeltaVsPoolOnly =
      poolModel != null ? row50k.outUsd - poolModel.outUsd : null;
    routingAt50k = {
      sizeUsd: row50k.sizeUsd,
      routedShortfallPct: row50k.executionShortfallPct,
      poolOnlyImpactPct: poolModel?.impactPct ?? null,
      depthMultiplier,
      usdcDeltaVsPoolOnly,
    };
  }

  return {
    fdvUsd: fdv,
    exitCapacity5PctUsd: cap5,
    exitCapacity5PctKind: l5?.kind ?? null,
    paperToExitMultiple,
    paperToExitIsUpperBound: Boolean(isCapped),
    exitableFdvPct5,
    routingAt50k,
  };
}

export function computeMarketRegime(ohlcv: CgOhlcvPoint[]): MarketRegimeSummary {
  const valid = [...ohlcv]
    .filter((p) => Number.isFinite(p.c) && p.c > 0 && Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);

  if (valid.length === 0) {
    return {
      candleCount: 0,
      windowHours: 0,
      highUsd: null,
      lowUsd: null,
      lastCloseUsd: null,
      drawdownFromHighPct: null,
      realizedHourlyVolPct: null,
      dailyScaledVolPct: null,
      totalVolumeWindowUsd: null,
      regimeLabel: "unavailable",
    };
  }

  const highUsd = Math.max(...valid.map((p) => (Number.isFinite(p.h) && p.h > 0 ? p.h : p.c)));
  const lowUsd = Math.min(...valid.map((p) => (Number.isFinite(p.l) && p.l > 0 ? p.l : p.c)));
  const lastCloseUsd = valid[valid.length - 1].c;
  const drawdownFromHighPct = highUsd > 0 ? ((lastCloseUsd - highUsd) / highUsd) * 100 : null;
  const totalVolumeWindowUsd = valid.reduce((acc, p) => acc + (Number.isFinite(p.v) && p.v > 0 ? p.v : 0), 0);

  let realizedHourlyVolPct: number | null = null;
  let dailyScaledVolPct: number | null = null;
  if (valid.length >= 6) {
    const returns: number[] = [];
    for (let i = 1; i < valid.length; i++) {
      const r = Math.log(valid[i].c / valid[i - 1].c);
      if (Number.isFinite(r)) returns.push(r);
    }
    if (returns.length >= 5) {
      const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
      const variance =
        returns.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (returns.length - 1);
      realizedHourlyVolPct = Math.sqrt(Math.max(0, variance)) * 100;
      dailyScaledVolPct = realizedHourlyVolPct * Math.sqrt(24);
    }
  }

  const regimeLabel: MarketRegimeSummary["regimeLabel"] =
    dailyScaledVolPct == null
      ? "unavailable"
      : dailyScaledVolPct < 4
      ? "calm"
      : dailyScaledVolPct < 10
      ? "active"
      : "high-volatility";

  return {
    candleCount: valid.length,
    windowHours: valid.length,
    highUsd,
    lowUsd,
    lastCloseUsd,
    drawdownFromHighPct,
    realizedHourlyVolPct,
    dailyScaledVolPct,
    totalVolumeWindowUsd,
    regimeLabel,
  };
}

/**
 * Pure log-size interpolation along observed Jupiter live probes for instant
 * stress-slider preview (UI must clearly label previews as interpolated and
 * offer a live Jupiter quote button for exact verification).
 */
export function interpolateProbeShortfall(
  probes: { sizeUsd: number; executionShortfallPct: number }[],
  sizeUsd: number
): { shortfallPct: number; clamped: "below-min" | "above-max" | "bracketed" } | null {
  if (!Number.isFinite(sizeUsd) || sizeUsd <= 0 || probes.length === 0) return null;
  const sorted = [...probes]
    .filter((p) => Number.isFinite(p.sizeUsd) && p.sizeUsd > 0 && Number.isFinite(p.executionShortfallPct))
    .sort((a, b) => a.sizeUsd - b.sizeUsd);
  if (sorted.length === 0) return null;
  if (sizeUsd <= sorted[0].sizeUsd) {
    return { shortfallPct: sorted[0].executionShortfallPct, clamped: "below-min" };
  }
  if (sizeUsd >= sorted[sorted.length - 1].sizeUsd) {
    return { shortfallPct: sorted[sorted.length - 1].executionShortfallPct, clamped: "above-max" };
  }
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (sizeUsd >= a.sizeUsd && sizeUsd <= b.sizeUsd) {
      const denom = Math.log(b.sizeUsd) - Math.log(a.sizeUsd);
      const t = denom > 0 ? (Math.log(sizeUsd) - Math.log(a.sizeUsd)) / denom : 0;
      const shortfallPct = a.executionShortfallPct + t * (b.executionShortfallPct - a.executionShortfallPct);
      return { shortfallPct, clamped: "bracketed" };
    }
  }
  return null;
}
