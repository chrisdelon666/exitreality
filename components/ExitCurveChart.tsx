"use client";

import { useMemo, useState } from "react";
import { fmtPct, fmtPrice, fmtUsd, poolOnlyEstimate, shortfallLabel, shortfallTone } from "@/lib/math";
import { interpolateProbeShortfall } from "@/lib/fragility";

interface ProbePoint {
  sizeUsd: number;
  executionShortfallPct: number;
}

interface CustomQuotePreview {
  sizeUsd: number;
  outUsd: number;
  executionShortfallPct: number;
  feeBps: number;
  router: string | null;
  effectivePriceUsd: number;
}

interface ExitCurveChartProps {
  symbol: string;
  probes: ProbePoint[];
  topPoolReserveUsd: number | null;
  onQuoteSize: (sizeUsd: number) => void;
  customSize?: string;
  onCustomSizeChange?: (val: string) => void;
  customRow?: CustomQuotePreview | null;
  customLoading?: boolean;
  customError?: string | null;
}

function logScale(val: number, minV: number, maxV: number): number {
  const lo = Math.log10(Math.max(1, minV));
  const hi = Math.log10(Math.max(minV + 1, maxV));
  return hi > lo ? (Math.log10(Math.max(1, val)) - lo) / (hi - lo) : 0;
}

function sliderToUsd(pct: number, minV: number, maxV: number): number {
  const lo = Math.log10(Math.max(100, minV));
  const hi = Math.log10(Math.max(minV + 1, maxV));
  const raw = Math.pow(10, lo + (pct / 100) * (hi - lo));
  if (raw < 1000) return Math.round(raw / 50) * 50;
  if (raw < 10000) return Math.round(raw / 250) * 250;
  return Math.round(raw / 1000) * 1000;
}

export function ExitCurveChart({
  symbol,
  probes,
  topPoolReserveUsd,
  onQuoteSize,
  customSize,
  onCustomSizeChange,
  customRow,
  customLoading,
  customError,
}: ExitCurveChartProps) {
  const sorted = useMemo(
    () =>
      [...probes]
        .filter((p) => Number.isFinite(p.sizeUsd) && p.sizeUsd > 0 && Number.isFinite(p.executionShortfallPct))
        .sort((a, b) => a.sizeUsd - b.sizeUsd),
    [probes]
  );

  const minSize = sorted[0]?.sizeUsd ?? 250;
  const maxSize = sorted[sorted.length - 1]?.sizeUsd ?? 200000;
  const [sliderPct, setSliderPct] = useState(66);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const sliderUsd = useMemo(() => sliderToUsd(sliderPct, minSize, maxSize), [sliderPct, minSize, maxSize]);
  const preview = useMemo(() => interpolateProbeShortfall(sorted, sliderUsd), [sorted, sliderUsd]);
  const previewPoolOnly = useMemo(
    () => (topPoolReserveUsd != null && topPoolReserveUsd > 0 ? poolOnlyEstimate(sliderUsd, topPoolReserveUsd) : null),
    [sliderUsd, topPoolReserveUsd]
  );

  if (sorted.length < 2) return null;

  const W = 760;
  const H = 240;
  const padL = 50;
  const padR = 26;
  const padT = 22;
  const padB = 32;

  const poolPoints = sorted
    .map((p) => {
      const est = topPoolReserveUsd && topPoolReserveUsd > 0 ? poolOnlyEstimate(p.sizeUsd, topPoolReserveUsd) : null;
      return est ? { sizeUsd: p.sizeUsd, impactPct: est.impactPct } : null;
    })
    .filter((p): p is { sizeUsd: number; impactPct: number } => p != null);

  // Anchor Y-axis primarily to the real Jupiter routed curve so it occupies 55%-80% of canvas height
  // (never squashed flat by extreme x*y=k blowup); clip & explicitly label overflow on the x*y=k line.
  const maxRouted = Math.max(...sorted.map((p) => Math.max(0, p.executionShortfallPct)), 2);
  const yMax = Math.max(6, Math.min(24, Math.ceil(maxRouted * 1.65)));
  const poolOverflowMax = poolPoints.length > 0 ? Math.max(...poolPoints.map((p) => p.impactPct)) : 0;
  const poolClipped = poolOverflowMax > yMax;

  const xPos = (usd: number) => padL + logScale(usd, minSize, maxSize) * (W - padL - padR);
  const yPos = (pct: number) => {
    const clamped = Math.max(0, Math.min(yMax, pct));
    return padT + (1 - clamped / yMax) * (H - padT - padB);
  };

  const routedPath = sorted
    .map((p, i) => `${i === 0 ? "M" : "L"}${xPos(p.sizeUsd).toFixed(1)},${yPos(p.executionShortfallPct).toFixed(1)}`)
    .join(" ");
  const routedArea = `${routedPath} L${xPos(sorted[sorted.length - 1].sizeUsd).toFixed(1)},${(H - padB).toFixed(1)} L${xPos(sorted[0].sizeUsd).toFixed(1)},${(H - padB).toFixed(1)} Z`;

  // Only plot unclipped portion of poolPoints up to yMax cleanly via SVG clipPath (never flattens artificially!)
  const poolRawPath =
    poolPoints.length >= 2
      ? poolPoints
          .map((p, i) => {
            const rawY = padT + (1 - p.impactPct / yMax) * (H - padT - padB);
            return `${i === 0 ? "M" : "L"}${xPos(p.sizeUsd).toFixed(1)},${rawY.toFixed(1)}`;
          })
          .join(" ")
      : null;

  const thresholds = (yMax >= 16 ? [5, 10, 15, 20] : yMax >= 9 ? [2, 5, 10] : [1, 2, 5]).filter((t) => t <= yMax);
  const tickSizes = [250, 1000, 5000, 25000, 100000, 200000].filter((s) => s >= minSize && s <= maxSize);

  const sliderX = xPos(sliderUsd);
  const sliderY = preview ? yPos(preview.shortfallPct) : null;
  const estOutUsd = preview ? sliderUsd * (1 - preview.shortfallPct / 100) : null;
  const hovered = hoveredIdx != null ? sorted[hoveredIdx] : null;

  return (
    <div className="mt-4 rounded-xl border border-slate-700/80 bg-slate-950/60 p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-300">
            Interactive exit liquidity curve — Jupiter routed reality vs. top-pool x·y=k illusion
          </p>
          <p className="text-[11px] text-slate-400">
            {sorted.length} live Jupiter v2 probes ({fmtUsd(minSize, 0)} → {fmtUsd(maxSize, 0)}, log USD axis). Hover nodes or drag slider.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-4 rounded-sm bg-emerald-400" /> Routed Jupiter v2 (live)
          </span>
          {poolRawPath && (
            <span className="inline-flex items-center gap-1.5 text-slate-400">
              <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-rose-400/80" /> Top-pool x·y=k model
              {poolClipped && <span className="text-rose-300">(exceeds {yMax}% axis → up to {fmtPct(poolOverflowMax, 1)})</span>}
            </span>
          )}
        </div>
      </div>

      <div className="relative overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[520px]" role="img" aria-label={`Exit liquidity curve for ${symbol}`}>
          <defs>
            <linearGradient id="exitCurveFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
            </linearGradient>
            <clipPath id="exitPlotClip">
              <rect x={padL} y={padT} width={W - padL - padR} height={H - padT - padB} />
            </clipPath>
          </defs>

          {thresholds.map((t) => {
            const yy = yPos(t);
            return (
              <g key={t}>
                <line x1={padL} y1={yy} x2={W - padR} y2={yy} stroke="#334155" strokeDasharray="3 4" strokeWidth="1" />
                <text x={padL - 8} y={yy + 3.5} fill="#94a3b8" fontSize="10" textAnchor="end">{t}%</text>
              </g>
            );
          })}
          <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} stroke="#475569" strokeWidth="1" />
          <text x={padL - 8} y={H - padB + 3.5} fill="#94a3b8" fontSize="10" textAnchor="end">0%</text>

          {tickSizes.map((s) => {
            const xx = xPos(s);
            return (
              <g key={s}>
                <line x1={xx} y1={H - padB} x2={xx} y2={H - padB + 4} stroke="#475569" strokeWidth="1" />
                <text x={xx} y={H - 10} fill="#94a3b8" fontSize="10" textAnchor="middle">
                  {s >= 1000 ? `$${s / 1000}k` : `$${s}`}
                </text>
              </g>
            );
          })}

          {poolRawPath && (
            <path d={poolRawPath} clipPath="url(#exitPlotClip)" fill="none" stroke="#fb7185" strokeWidth="1.75" strokeDasharray="5 4" opacity="0.82" />
          )}

          <path d={routedArea} fill="url(#exitCurveFill)" />
          <path d={routedPath} fill="none" stroke="#34d399" strokeWidth="2.5" strokeLinejoin="round" />

          {sliderY != null && (
            <g>
              <line x1={sliderX} y1={padT} x2={sliderX} y2={H - padB} stroke="#38bdf8" strokeDasharray="2 3" strokeWidth="1.2" />
              <circle cx={sliderX} cy={sliderY} r="6" fill="#0ea5e9" stroke="#f8fafc" strokeWidth="2" />
            </g>
          )}

          {sorted.map((p, idx) => {
            const cx = xPos(p.sizeUsd);
            const cy = yPos(p.executionShortfallPct);
            const tone = shortfallTone(p.executionShortfallPct);
            const fill = tone === "severe" ? "#f87171" : tone === "cost" ? "#fbbf24" : "#34d399";
            const isHov = hoveredIdx === idx;
            return (
              <circle
                key={p.sizeUsd}
                cx={cx}
                cy={cy}
                r={isHov ? 6.5 : 4.2}
                fill={fill}
                stroke="#0f172a"
                strokeWidth="1.5"
                className="cursor-pointer transition-all"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              />
            );
          })}
        </svg>
      </div>

      {/* Stress slider + inline live quote result */}
      <div className="mt-3 rounded-lg border border-slate-800 bg-slate-900/80 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="font-semibold text-slate-200" htmlFor="exit-stress-slider">
            Position-size stress slider: <span className="text-sky-300 tabular-nums">{fmtUsd(sliderUsd, 0)}</span> of ${symbol}
          </label>
          {hovered ? (
            <span className="rounded bg-slate-800 px-2 py-0.5 text-emerald-300 tabular-nums">
              Live probe {fmtUsd(hovered.sizeUsd, 0)} → {hovered.executionShortfallPct > 0 ? "+" : ""}{fmtPct(hovered.executionShortfallPct)} shortfall
            </span>
          ) : (
            <span className="text-[11px] text-slate-400">Interpolated preview between live probes (click Quote live for exact order)</span>
          )}
        </div>
        <input
          id="exit-stress-slider"
          type="range"
          min={0}
          max={100}
          step={1}
          value={sliderPct}
          onChange={(e) => setSliderPct(Number(e.target.value))}
          className="mt-2 h-2 w-full cursor-pointer appearance-none rounded-lg bg-slate-700 accent-sky-400"
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-300 tabular-nums">
            {preview && estOutUsd != null && (
              <>
                <span>
                  Curve preview: <b className="text-emerald-300">{fmtUsd(estOutUsd)}</b>{" "}
                  ({preview.shortfallPct > 0 ? "+" : ""}{fmtPct(preview.shortfallPct)} shortfall)
                </span>
                {previewPoolOnly && (
                  <span className="text-slate-400">
                    vs. top-pool x·y=k: <b className="text-rose-300">{fmtPct(previewPoolOnly.impactPct)}</b> ({fmtUsd(previewPoolOnly.outUsd)})
                  </span>
                )}
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onCustomSizeChange && (
              <div className="flex items-center gap-1.5">
                <label htmlFor="exact-usd-input" className="text-[11px] text-slate-400">Exact USD:</label>
                <input
                  id="exact-usd-input"
                  className="input !min-h-9 !w-28 !px-2.5 !py-1 text-xs tabular-nums"
                  type="number"
                  min={10}
                  max={1000000}
                  value={customSize ?? ""}
                  onChange={(e) => onCustomSizeChange(e.target.value)}
                  placeholder="25000"
                  aria-label="Custom USD size"
                />
              </div>
            )}
            <button
              type="button"
              className="btn !min-h-9 !px-3 !py-1 text-xs font-bold text-sky-200 hover:border-sky-400"
              onClick={() => onQuoteSize(sliderUsd)}
            >
              Quote {fmtUsd(sliderUsd, 0)} live →
            </button>
          </div>
        </div>

        {/* Inline live quote output directly beneath slider */}
        {customLoading && <p className="mt-2 border-t border-slate-800 pt-2 text-xs text-sky-300">Quoting exact size live via Jupiter v2…</p>}
        {customError && !customLoading && <p className="mt-2 border-t border-slate-800 pt-2 text-xs text-red-300">Live quote failed: {customError}</p>}
        {customRow && !customLoading && (
          <p className="mt-2 border-t border-slate-800 pt-2 text-xs text-slate-200 tabular-nums">
            <span className="mr-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 font-bold text-emerald-300">LIVE QUOTE</span>
            Selling <b>{fmtUsd(customRow.sizeUsd, 0)}</b> of ${symbol} → receive <b className="text-emerald-300">{fmtUsd(customRow.outUsd)}</b>{" "}
            ({customRow.executionShortfallPct > 0 ? "+" : ""}{fmtPct(customRow.executionShortfallPct)} {shortfallLabel(customRow.executionShortfallPct)}, fee {customRow.feeBps} bps info, router {customRow.router ?? "—"}, eff. {fmtPrice(customRow.effectivePriceUsd)}).
          </p>
        )}
      </div>
    </div>
  );
}
