"use client";

import { useMemo, useState } from "react";
import { fmtPct, fmtPrice } from "@/lib/math";
import type { MarketRegimeSummary } from "@/lib/fragility";

interface OhlcvPoint {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

interface OhlcvChartProps {
  ohlcv24h: OhlcvPoint[];
  ohlcv7d: OhlcvPoint[];
  regime: MarketRegimeSummary | null;
}

function fmtCompactUsd(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return "$" + n.toFixed(0);
}

export function OhlcvChart({ ohlcv24h, ohlcv7d, regime }: OhlcvChartProps) {
  const [windowMode, setWindowMode] = useState<"7d" | "24h">(ohlcv7d.length >= 24 ? "7d" : "24h");
  const pts = useMemo(() => {
    const raw = windowMode === "7d" && ohlcv7d.length >= 2 ? ohlcv7d : ohlcv24h;
    return [...raw].filter((p) => Number.isFinite(p.c) && p.c > 0).sort((a, b) => a.t - b.t);
  }, [windowMode, ohlcv24h, ohlcv7d]);

  if (pts.length < 2) return null;

  const W = 540;
  const H = 156;
  const padL = 8;
  const padR = 8;
  const padT = 12;
  const volH = 30;
  const priceH = H - padT - volH - 12;

  const closes = pts.map((p) => p.c);
  const vols = pts.map((p) => Math.max(0, p.v || 0));
  const minP = Math.min(...closes);
  const maxP = Math.max(...closes);
  const rangeP = maxP - minP || 1;
  const maxV = Math.max(...vols, 1);
  const up = closes[closes.length - 1] >= closes[0];
  const stroke = up ? "#34d399" : "#f87171";

  const x = (i: number) => padL + (i / Math.max(1, pts.length - 1)) * (W - padL - padR);
  const yP = (c: number) => padT + (1 - (c - minP) / rangeP) * priceH;

  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${yP(p.c).toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${x(pts.length - 1).toFixed(1)},${(padT + priceH).toFixed(1)} L${x(0).toFixed(1)},${(padT + priceH).toFixed(1)} Z`;
  const barW = Math.max(1.5, ((W - padL - padR) / pts.length) * 0.65);

  const windowChangePct = closes[0] > 0 ? ((closes[closes.length - 1] - closes[0]) / closes[0]) * 100 : null;

  return (
    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-slate-300">
            Top-pool price &amp; volume ({windowMode === "7d" ? `${pts.length}h CoinGecko OHLCV` : "24h hourly closes"})
          </p>
          <p className="text-[11px] text-slate-400 tabular-nums">
            Range {fmtPrice(minP)} – {fmtPrice(maxP)}
            {windowChangePct != null && (
              <span className={`ml-2 font-semibold ${windowChangePct >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                ({windowChangePct >= 0 ? "+" : ""}{fmtPct(windowChangePct)})
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setWindowMode("24h")}
            className={`rounded px-2 py-0.5 text-[11px] font-bold ${windowMode === "24h" ? "bg-emerald-500 text-emerald-950" : "bg-slate-800 text-slate-300"}`}
          >
            24h
          </button>
          {ohlcv7d.length > 24 && (
            <button
              type="button"
              onClick={() => setWindowMode("7d")}
              className={`rounded px-2 py-0.5 text-[11px] font-bold ${windowMode === "7d" ? "bg-emerald-500 text-emerald-950" : "bg-slate-800 text-slate-300"}`}
            >
              7d
            </button>
          )}
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="CoinGecko hourly OHLCV price and volume chart">
        <defs>
          <linearGradient id="ohlcvArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.25" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#ohlcvArea)" />
        <path d={linePath} fill="none" stroke={stroke} strokeWidth="2" />
        {/* Volume histogram at bottom */}
        {pts.map((p, i) => {
          const vh = Math.max(1, (Math.max(0, p.v || 0) / maxV) * volH);
          return (
            <rect
              key={p.t}
              x={x(i) - barW / 2}
              y={H - vh}
              width={barW}
              height={vh}
              fill={p.c >= p.o ? "#10b981" : "#f43f5e"}
              opacity="0.38"
            />
          );
        })}
      </svg>

      {regime && regime.regimeLabel !== "unavailable" && (
        <div className="mt-2 grid grid-cols-3 gap-2 border-t border-slate-800/80 pt-2 text-[11px] tabular-nums">
          <div>
            <span className="block text-slate-500">Realized daily σ</span>
            <span className="font-bold text-slate-200">
              {regime.dailyScaledVolPct != null ? fmtPct(regime.dailyScaledVolPct, 1) : "—"}
              <span className="ml-1 font-normal text-slate-400">({regime.regimeLabel})</span>
            </span>
          </div>
          <div>
            <span className="block text-slate-500">Drawdown from {regime.windowHours}h high</span>
            <span className={`font-bold ${(regime.drawdownFromHighPct ?? 0) < -15 ? "text-amber-300" : "text-slate-200"}`}>
              {regime.drawdownFromHighPct != null ? fmtPct(regime.drawdownFromHighPct, 1) : "—"}
            </span>
          </div>
          <div>
            <span className="block text-slate-500">{regime.windowHours}h pool volume</span>
            <span className="font-bold text-slate-200">{fmtCompactUsd(regime.totalVolumeWindowUsd)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
