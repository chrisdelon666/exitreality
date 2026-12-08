"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { DEFAULT_MINT, isValidMint } from "@/lib/tokens";
import {
  fmtUsd,
  fmtPct,
  fmtPrice,
  fmtDateTime,
  shortfallTone,
  shortfallLabel,
} from "@/lib/math";

function fmtShortfall(p: number): string {
  return (p > 0 ? "+" : "") + fmtPct(p);
}
function shortfallClass(p: number | null | undefined): string {
  switch (shortfallTone(p)) {
    case "severe": return "text-red-400";
    case "cost": return "text-amber-300";
    case "improvement": return "text-emerald-300";
    default: return "text-slate-300";
  }
}
function ladderLabel(l: any): string {
  if (l.kind === "capped") return `≥${fmtUsd(l.sizeUsd ?? 0, 0)}`;
  if (l.sizeUsd != null) return fmtUsd(l.sizeUsd, 0);
  return "—";
}

function EmbedInner() {
  const params = useSearchParams();
  const rawMint = params.get("mint");
  const invalidMint = Boolean(rawMint && !isValidMint(rawMint));
  const mint = rawMint && isValidMint(rawMint) ? rawMint : DEFAULT_MINT;
  const [data, setData] = useState<any>(null);
  const [concentration, setConcentration] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (invalidMint) {
      setData(null);
      setError("Invalid mint in this embed URL (need base58 decoding to 32 bytes). No request was sent.");
      return;
    }
    let active = true;
    const qs = new URLSearchParams({ mint });
    fetch(`/api/embed?${qs.toString()}`)
      .then((r) => r.json())
      .then((j) => {
        if (!active) return;
        if (j.error) throw new Error(j.error);
        setData(j.data);
      })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : "Failed to load"); });
    fetch(`/api/concentration?${qs.toString()}&lite=1`)
      .then((r) => r.json())
      .then((j) => { if (active && j.data) setConcentration(j.data); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [mint, invalidMint]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#070b12] p-3">
      <div className="card w-full max-w-xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500 text-base font-black text-emerald-950">⇄</span>
            <div>
              <p className="text-sm font-black leading-tight">ExitReality</p>
              <p className="text-[11px] leading-tight text-slate-400">What can you actually exit for?</p>
            </div>
          </div>
          <a href={`/?${new URLSearchParams({ mint }).toString()}`} target="_blank" rel="noreferrer" className="text-xs font-semibold text-sky-400 underline">Open full dashboard ↗</a>
        </div>

        <p className="mt-2 text-[11px] font-semibold text-slate-300">
          Data by <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>
          <span className="font-normal text-slate-500"> · Jupiter Swap API v2 (quote-only)</span>
        </p>

        {error && <p className="mt-4 text-sm font-semibold text-red-300">Live data unavailable: {error}</p>}
        {!data && !error && <p className="mt-4 text-sm text-slate-400">Loading live data…</p>}
        {!data && !error && <div className="mt-2 space-y-2"><div className="skeleton h-8 w-2/3" /><div className="skeleton h-20 w-full" /></div>}

        {data && (
          <>
            <div className="mt-4 flex flex-wrap items-baseline gap-x-3">
              <span className="text-2xl font-black">${data.symbol}</span>
              <span className="text-xl font-bold tabular-nums">{fmtPrice(data.priceUsd)}</span>
              <span className={`text-sm font-bold ${(data.priceChange24hPct ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                {data.priceChange24hPct != null ? fmtPct(data.priceChange24hPct) : "—"} 24h
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              FDV {data.fdvUsd != null ? fmtUsd(data.fdvUsd, 0) : "—"} · 24h vol {data.volume24hUsd != null ? fmtUsd(data.volume24hUsd, 0) : "—"}
              {data.topPool ? ` · Top pool ${data.topPool.name}: ${fmtUsd(data.topPool.reserveUsd ?? 0, 0)}` : ""}
              {data.intel?.paperToExitMultiple != null ? ` · Paper-to-Exit (≤5%): ${data.intel.paperToExitIsUpperBound ? "≤" : ""}${Math.round(data.intel.paperToExitMultiple).toLocaleString()}×` : ""}
              {data.fragility?.poolHhi != null ? ` · ${data.fragility.poolCount} pools (HHI ${data.fragility.poolHhi.toLocaleString()})` : ""}
            </p>

            <div className="mt-4 grid grid-cols-1 gap-2 text-center sm:grid-cols-3">
              {data.exit.map((r: any) => (
                <div key={r.sizeUsd} className="rounded-xl bg-slate-800/60 p-3">
                  <p className="text-xs text-slate-400">Sell {fmtUsd(r.sizeUsd, 0)}</p>
                  <p className="mt-0.5 text-base font-black text-emerald-300 tabular-nums">{fmtUsd(r.outUsd)}</p>
                  <p className={`text-xs font-bold ${shortfallClass(r.executionShortfallPct)}`}>{fmtShortfall(r.executionShortfallPct)} {shortfallLabel(r.executionShortfallPct)}</p>
                </div>
              ))}
              {(data.unquotableSizes ?? []).map((u: any) => (
                <div key={`unq-${u.sizeUsd}`} className="rounded-xl bg-slate-800/60 p-3">
                  <p className="text-xs text-slate-400">Sell {fmtUsd(u.sizeUsd, 0)}</p>
                  <p className="mt-0.5 text-sm font-bold text-amber-300">No route</p>
                  <p className="text-[11px] text-slate-500">Exceeds pool LP</p>
                </div>
              ))}
            </div>

            <p className="mt-3 text-xs text-slate-500">
              Exit ladder: {data.ladder.map((l: any) => `≤${l.thresholdPct}% → ${ladderLabel(l)}${l.kind === "capped" ? " (at least)" : l.kind === "verified" ? " (verified)" : ""}`).join(" · ")}
            </p>
            {concentration && concentration.top10SharePct != null && (
              <p className="mt-1 text-xs text-slate-500">
                Holder concentration: top 10 {concentration.sourceKind === "coingecko-top-holders" ? "holders" : "token accounts"} hold {fmtPct(concentration.top10SharePct)} of supply ({concentration.source} — not a verified owner breakdown).
              </p>
            )}
            <p className="mt-2 text-[11px] text-slate-500">
              Quotes only — nothing executed. Data by <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> · Jupiter Swap API v2 (quote-only) · {fmtDateTime(data.fetchedAt)} · Not financial advice.
            </p>
          </>
        )}
      </div>
    </main>
  );
}

export default function EmbedPage() {
  return (
    <Suspense fallback={<main className="flex min-h-screen items-center justify-center bg-[#070b12] p-3"><div className="skeleton h-64 w-full max-w-xl" /></main>}>
      <EmbedInner />
    </Suspense>
  );
}
