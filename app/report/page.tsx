"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { DEFAULT_MINT, KNOWN_TOKENS, SOLANA_RWA_TOKENS, isValidMint } from "@/lib/tokens";
import {
  fmtUsd,
  fmtPct,
  fmtPrice,
  fmtDateTime,
  fmtTime,
  truncMint,
  shortfallTone,
  shortfallLabel,
} from "@/lib/math";
import { computeExitIntelligence } from "@/lib/fragility";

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
  if (l.kind === "capped") return `at least ${fmtUsd(l.sizeUsd ?? 0, 0)} (capped — max tested ${fmtUsd(l.maxTestedUsd ?? 0, 0)} still fits)`;
  if (l.kind === "verified") return `${fmtUsd(l.sizeUsd ?? 0, 0)} (verified by a live quote)`;
  if (l.kind === "observed") return `${fmtUsd(l.sizeUsd ?? 0, 0)} (largest probed size that fits)`;
  if (l.kind === "below-minimum") return "— (smallest probe already exceeds the threshold)";
  return "—";
}

function ReportInner() {
  const params = useSearchParams();
  const rawMint = params.get("mint");
  const invalidMint = Boolean(rawMint && !isValidMint(rawMint));
  const mint = rawMint && isValidMint(rawMint) ? rawMint : DEFAULT_MINT;
  const [analyze, setAnalyze] = useState<any>(null);
  const [exit, setExit] = useState<any>(null);
  const [compare, setCompare] = useState<any>(null);
  const [concentration, setConcentration] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);

  useEffect(() => {
    if (invalidMint) {
      setLoading(false);
      setError("Invalid mint in this report URL (need base58 decoding to 32 bytes). No request was sent");
      return;
    }
    let active = true;
    (async () => {
      try {
        const qs = new URLSearchParams({ mint });
        const [a, e, c] = await Promise.all([
          fetch(`/api/analyze?${qs.toString()}`).then((r) => r.json()),
          fetch(`/api/exit?${new URLSearchParams({ mint, sizes: "1000,10000,50000" }).toString()}`).then((r) => r.json()),
          fetch(`/api/concentration?${qs.toString()}&lite=1`).then((r) => r.json()).catch(() => null),
        ]);
        if (!active) return;
        if (a.error) throw new Error(a.error);
        if (e.error) throw new Error(e.error);
        setAnalyze(a.data);
        setExit(e.data);
        if (c?.data) setConcentration(c.data);
        const isRwa = SOLANA_RWA_TOKENS.some((t) => t.mint === mint);
        const peerMints = isRwa
          ? SOLANA_RWA_TOKENS.slice(0, 3).map((t) => t.mint)
          : KNOWN_TOKENS.some((t) => t.mint === mint)
          ? KNOWN_TOKENS.map((t) => t.mint)
          : [mint, KNOWN_TOKENS[1].mint, KNOWN_TOKENS[2].mint];
        fetch(`/api/compare?${new URLSearchParams({ mints: peerMints.join(","), sizes: "1000,10000,50000" }).toString()}`)
          .then((r) => r.json())
          .then((j) => { if (active && j.data) setCompare(j.data); })
          .catch(() => undefined);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : "Failed to load report data");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [mint, invalidMint]);

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 2000);
    } catch { /* clipboard unavailable */ }
  };

  const downloadBrief = async () => {
    setBriefBusy(true);
    try {
      const r = await fetch(`/api/brief?${new URLSearchParams({ mint, format: "md" }).toString()}`);
      if (!r.ok) throw new Error("Brief request failed");
      const md = await r.text();
      const blob = new Blob([md], { type: "text/markdown" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `exitreality-brief-${analyze?.symbol ?? "token"}-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      URL.revokeObjectURL(url);
    } catch { /* retry from the dashboard */ } finally {
      setBriefBusy(false);
    }
  };

  const symbol = analyze?.symbol ?? KNOWN_TOKENS.find((t) => t.mint === mint)?.symbol ?? "?";
  const url = typeof window !== "undefined" ? window.location.href : "";
  const summary = analyze && exit
    ? `ExitReality report — $${symbol}: price ${fmtPrice(analyze.token.priceUsd)}, FDV $${Number(analyze.token.fdvUsd ?? 0).toLocaleString()}, top pool reserve $${Number(analyze.topPool?.reserveUsd ?? 0).toLocaleString()}. ` +
      exit.rows.map((r: any) => `$${r.sizeUsd.toLocaleString()} → $${r.outUsd.toFixed(2)} (${fmtShortfall(r.executionShortfallPct)} shortfall)`).join(" · ") +
      `. Live: CoinGecko + Jupiter v2. ${url}`
    : "";

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <div className="no-print mb-4 flex flex-wrap items-center gap-1.5">
        <a className="btn !min-h-9 !px-3 !py-1.5 text-xs" href={`/?${new URLSearchParams({ mint }).toString()}`}>← Dashboard</a>
        <button className="btn !min-h-9 !px-3 !py-1.5 text-xs" onClick={() => window.print()}>Print / PDF</button>
        <button className="btn btn-primary !min-h-9 !px-3 !py-1.5 text-xs" onClick={() => copy("link", url)}>{copied === "link" ? "Link copied ✓" : "Copy link"}</button>
        <button className="btn !min-h-9 !px-3 !py-1.5 text-xs" onClick={() => copy("x", summary)}>{copied === "x" ? "Summary copied ✓" : "Copy for X"}</button>
        <button className="btn !min-h-9 !px-3 !py-1.5 text-xs" onClick={downloadBrief} disabled={briefBusy}>{briefBusy ? "Building…" : "⬇ Brief (.md)"}</button>
      </div>

      <div className="card p-6">
        <h1 className="text-2xl font-black">ExitReality — Exit Liquidity Report</h1>
        <p className="mt-1 text-sm font-semibold text-slate-200">
          Data by <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>
          <span className="font-normal text-slate-400"> · Jupiter Swap API v2 (quote-only) · Solana RPC</span>
        </p>
        {invalidMint ? (
          <p className="mt-1 text-sm font-semibold text-red-300">Invalid mint in the URL — no token data requested.</p>
        ) : (
          <p className="mt-1 text-slate-400">
            Token <b className="text-slate-200">${symbol}</b> · <span className="mono text-xs">{truncMint(mint)}</span>
            <span className="mono block text-xs break-all">{mint}</span>
          </p>
        )}
        <p className="mt-1 text-xs text-slate-500">
          Generated {fmtDateTime(analyze?.fetchedAt)} · Sources: CoinGecko Onchain API, Jupiter Swap API v2 (quote-only), Solana RPC
        </p>

        {loading && <div className="mt-6 space-y-3"><div className="skeleton h-6 w-2/3" /><div className="skeleton h-24 w-full" /></div>}
        {error && <p className="mt-6 font-semibold text-red-300">Could not load live data: {error}. No numbers were fabricated.</p>}

        {analyze && exit && (() => {
          const intel = computeExitIntelligence(analyze.token.fdvUsd, exit.ladder, exit.rows, analyze.topPool?.reserveUsd ?? null);
          const frag = analyze.fragility;
          const auth = analyze.authorities;
          return (
          <>
            <h2 className="mt-6 text-lg font-bold">Exit Reality Intelligence &amp; Market Snapshot (live)</h2>
            <dl className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
              <div className="rounded-lg border border-emerald-500/30 bg-slate-800/70 p-3">
                <dt className="text-xs text-emerald-300">Paper-to-Exit Multiple (≤5%)</dt>
                <dd className="text-lg font-black tabular-nums text-emerald-300">
                  {intel.paperToExitMultiple != null ? `${intel.paperToExitIsUpperBound ? "≤ " : ""}${Math.round(intel.paperToExitMultiple).toLocaleString()}×` : "—"}
                </dd>
              </div>
              <div className="rounded-lg bg-slate-800/60 p-3">
                <dt className="text-xs text-slate-400">Multi-Pool Depth &amp; HHI</dt>
                <dd className="text-lg font-bold tabular-nums">
                  {frag && frag.poolCount > 0 ? `$${Math.round(frag.totalTrackedReserveUsd).toLocaleString("en-US")}` : "—"}
                </dd>
                {frag?.poolHhi != null && <p className="text-[11px] text-slate-400">{frag.poolCount} pools · HHI {frag.poolHhi.toLocaleString()}</p>}
              </div>
              <div className="rounded-lg bg-slate-800/60 p-3">
                <dt className="text-xs text-slate-400">On-Chain Authorities</dt>
                <dd className="text-sm font-bold">
                  {auth ? `${auth.program === "spl-token-2022" ? "Token-2022" : "SPL"} · Mint ${auth.mintAuthorityRevoked ? "Revoked" : "Active"} · Freeze ${auth.freezeAuthorityRevoked ? "Revoked" : "Active"}` : "—"}
                </dd>
              </div>
              <div className="rounded-lg bg-slate-800/60 p-3"><dt className="text-xs text-slate-400">Price</dt><dd className="text-lg font-bold tabular-nums">{fmtPrice(analyze.token.priceUsd)}</dd></div>
              <div className="rounded-lg bg-slate-800/60 p-3"><dt className="text-xs text-slate-400">FDV</dt><dd className="text-lg font-bold">{analyze.token.fdvUsd != null ? `$${Number(analyze.token.fdvUsd).toLocaleString("en-US",{maximumFractionDigits:0})}` : "—"}</dd></div>
              <div className="rounded-lg bg-slate-800/60 p-3"><dt className="text-xs text-slate-400">24h volume</dt><dd className="text-lg font-bold">{analyze.token.volume24hUsd != null ? `$${Number(analyze.token.volume24hUsd).toLocaleString("en-US",{maximumFractionDigits:0})}` : "—"}</dd></div>
              <div className="rounded-lg bg-slate-800/60 p-3"><dt className="text-xs text-slate-400">Top pool</dt><dd className="text-lg font-bold">{analyze.topPool?.name ?? "—"}</dd></div>
              <div className="rounded-lg bg-slate-800/60 p-3"><dt className="text-xs text-slate-400">Top pool reserve</dt><dd className="text-lg font-bold">{analyze.topPool?.reserveUsd != null ? `$${Number(analyze.topPool.reserveUsd).toLocaleString("en-US",{maximumFractionDigits:0})}` : "—"}</dd></div>
              <div className="rounded-lg bg-slate-800/60 p-3"><dt className="text-xs text-slate-400">Locked liquidity</dt><dd className="text-lg font-bold">{analyze.topPool?.lockedLiquidityPct != null ? fmtPct(analyze.topPool.lockedLiquidityPct, analyze.topPool.lockedLiquidityPct > 0 && analyze.topPool.lockedLiquidityPct < 0.01 ? 4 : 2) : "—"}</dd></div>
            </dl>
            <p className="mt-2 text-xs text-slate-500">
              Decimals {analyze.decimals} (CoinGecko {analyze.decimalsSources.coingecko ?? "—"} · Solana RPC {analyze.decimalsSources.solanaRpc ?? "—"}).
              Holder data: {analyze.holdersAvailable ? "CoinGecko top_holders supported by the configured plan; actual source is shown below" : "CoinGecko top_holders requires Analyst+; actual source is shown below"}.
              Locked liquidity is the raw CoinGecko field value, shown un-rescaled as % (unit not stated in docs).
            </p>

            <h2 className="mt-6 text-lg font-bold">Exit simulation — sell ${symbol} → USDC (Jupiter v2, quote-only)</h2>
            <p className="mt-1 text-xs text-slate-500">Quotes, not executed transactions. Estimated execution shortfall = (USD sold − USDC received) / USD sold, vs the CoinGecko spot reference price at fetch time. Positive = cost; negative = price improvement. The Jupiter fee is already included in the amount received and is shown for information only — never subtracted again.</p>
            <p className="mb-1 mt-2 text-[11px] text-slate-500 sm:hidden">Swipe horizontally to see all columns →</p>
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Exit table; scroll horizontally on narrow screens">
            <table className="mt-2 w-full text-right text-sm tabular-nums">
              <thead><tr className="border-b border-slate-700 text-right text-xs uppercase text-slate-400"><th className="py-2 pr-8">Size</th><th className="py-2">Received</th><th className="py-2">Est. shortfall (+ = cost)</th><th className="py-2 pr-8">Fee*</th><th className="border-l border-slate-700 py-2 pl-6 text-left">Router</th></tr></thead>
              <tbody>
                {exit.rows.map((r: any) => (
                  <tr key={r.sizeUsd} className="border-b border-slate-800">
                    <td className="whitespace-nowrap py-2 font-bold">{fmtUsd(r.sizeUsd, 0)}</td>
                    <td className="whitespace-nowrap py-2 font-bold text-emerald-300">{fmtUsd(r.outUsd)}</td>
                    <td className={`whitespace-nowrap py-2 font-bold ${shortfallClass(r.executionShortfallPct)}`}>{fmtShortfall(r.executionShortfallPct)} <span className="text-xs font-normal text-slate-500">({shortfallLabel(r.executionShortfallPct)})</span></td>
                    <td className="whitespace-nowrap py-2 pr-8">{r.feeBps} bps (info only)</td>
                    <td className="border-l border-slate-800 py-2 pl-6 text-left">{r.router ?? "—"}</td>
                  </tr>
                ))}
                {(exit.unquotableSizes ?? []).map((u: any) => (
                  <tr key={`unq-${u.sizeUsd}`} className="border-b border-slate-800 text-amber-300">
                    <td className="whitespace-nowrap py-2 font-bold">{fmtUsd(u.sizeUsd, 0)}</td>
                    <td colSpan={4} className="py-2 text-left text-xs">No Jupiter route — exceeds available liquidity ({u.reason})</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>

            <h2 className="mt-6 text-lg font-bold">Exit ladder</h2>
            <ul className="mt-2 list-disc pl-5 text-sm text-slate-300">
              {exit.ladder.map((l: any) => (
                <li key={l.thresholdPct}>Max sell at ≤ {l.thresholdPct}% shortfall: <b>{ladderLabel(l)}</b></li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-slate-500">Bounded live probe quotes (max tested {fmtUsd(exit.maxTestedUsd, 0)}, {exit.probes?.length ?? 0} probes); bracketed thresholds verified with a live quote. “At least” entries are capped, not true maxima.</p>

            <h2 className="mt-6 text-lg font-bold">Cross-token comparison (same USD sizes)</h2>
            {compare ? (
              <>
                <p className="mb-1 mt-2 text-[11px] text-slate-500 sm:hidden">Swipe horizontally to see all sizes →</p>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Comparison table; scroll horizontally on narrow screens">
                <table className="mt-2 w-full text-right text-sm tabular-nums">
                  <thead><tr className="border-b border-slate-700 text-right text-xs uppercase text-slate-400"><th className="py-2 text-left">Token</th>{compare.sizes.map((s: number) => (<th key={s} className="py-2">{fmtUsd(s, 0)} shortfall</th>))}</tr></thead>
                  <tbody>
                    {compare.tokens.map((t: any) => (
                      <tr key={t.mint} className="border-b border-slate-800">
                        <td className="py-2 text-left font-bold">${t.symbol}</td>
                        {compare.sizes.map((s: number) => {
                          const row = t.rows.find((r: any) => r.sizeUsd === s);
                          const cheapest = t.cheapestAt?.find((c: any) => c.sizeUsd === s)?.isCheapest;
                          return (<td key={s} className={`py-2 font-bold ${shortfallClass(row?.executionShortfallPct)}`}>{row ? `${fmtShortfall(row.executionShortfallPct)}${row.executionShortfallPct < 0 ? " (improvement)" : row.executionShortfallPct === 0 ? " (neutral)" : ""}` : "—"}{cheapest ? " ★" : ""}</td>);
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
                <ul className="mt-2 list-disc pl-5 text-sm text-slate-300">
                  {compare.insights.map((ins: string, i: number) => (<li key={i}>{ins}</li>))}
                </ul>
              </>
            ) : (
              <p className="mt-2 text-sm text-slate-400">Comparison is loading live (9 quotes)…</p>
            )}

            <h2 className="mt-6 text-lg font-bold">Holder concentration ({concentration?.sourceKind === "coingecko-top-holders" ? "CoinGecko top holders" : concentration?.sourceKind === "solana-rpc-token-accounts" ? "Solana RPC token accounts" : "unavailable"})</h2>
            {concentration && concentration.accounts.length > 0 ? (
              <>
                <p className="mt-2 text-sm text-slate-300">
                  Top 1 / 3 / 5 / 10 {concentration.sourceKind === "coingecko-top-holders" ? "holders" : "token accounts"} (cumulative) hold{" "}
                  {[concentration.top1SharePct, concentration.top3SharePct, concentration.top5SharePct, concentration.top10SharePct].map((v: number | null) => v != null ? fmtPct(v) : "—").join(" / ")} of total supply.
                </p>
                <p className="mt-1 text-xs text-slate-500">{concentration.note}</p>
                <p className="mt-1 text-xs text-slate-500">Source: {concentration.source} · Fetched {fmtDateTime(concentration.fetchedAt)}.</p>
                {concentration.coinGeckoHoldersReason && <p className="mt-1 text-xs text-slate-500">CoinGecko top_holders: unavailable — {concentration.coinGeckoHoldersReason}</p>}
              </>
            ) : (
              <p className="mt-2 text-sm text-slate-400">Largest-account data unavailable right now — no concentration shares are reported, not estimated. {concentration?.note ?? ""}</p>
            )}

            <h2 className="mt-6 text-lg font-bold">Recent trades — {analyze.topPool?.name ?? "top pool"} (live)</h2>
            <ul className="mt-2 space-y-1 text-sm text-slate-300">
              {(analyze.topPool?.trades ?? []).slice(0, 5).map((t: any, i: number) => (
                <li key={`${t.txHash ?? "no-tx"}-${i}`}>• {t.blockTimestamp ? fmtTime(t.blockTimestamp) : "—"} — {t.kind} {t.volumeUsd != null ? fmtUsd(t.volumeUsd) : "—"}</li>
              ))}
              {(analyze.topPool?.trades ?? []).length === 0 && <li>No recent trades returned.</li>}
            </ul>

            <p className="mt-6 text-xs text-slate-500">
              Methodology: estimated execution shortfall = (USD sold − USDC received) / USD sold, from live Jupiter v2 quotes (no taker, transaction: null).
              Jupiter&apos;s priceImpactPct is reported separately and understates the true cost. Pool-only model estimates are not included in this report.
              Concentration is not a verified beneficial-ownership breakdown. Data fetched {fmtDateTime(exit.fetchedAt)}. Not financial advice.
              Data by <a className="underline" href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>.
              Built for the CoinGecko × Superteam Long Tail hackathon.
            </p>
          </>
          );
        })()}
      </div>
    </main>
  );
}

export default function ReportPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-3xl px-4 py-8"><div className="skeleton h-64 w-full" /></main>}>
      <ReportInner />
    </Suspense>
  );
}
