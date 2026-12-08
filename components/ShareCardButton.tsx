"use client";

import { useState } from "react";
import { fmtPct, fmtPrice, fmtUsd } from "@/lib/math";
import type { ExitIntelligenceSummary, PoolFragilitySummary } from "@/lib/fragility";

interface ShareCardProps {
  symbol: string;
  mint: string;
  priceUsd: number | null;
  fdvUsd: number | null;
  fetchedAt: string | null;
  rows: { sizeUsd: number; outUsd: number; executionShortfallPct: number }[];
  probes: { sizeUsd: number; executionShortfallPct: number }[];
  fragility: PoolFragilitySummary | null;
  intel: ExitIntelligenceSummary | null;
  compact?: boolean;
}

function compactUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  return fmtUsd(n, 0);
}

export function ShareCardButton({
  symbol,
  mint,
  priceUsd,
  fdvUsd,
  fetchedAt,
  rows,
  probes,
  fragility,
  intel,
  compact = false,
}: ShareCardProps) {
  const [busy, setBusy] = useState(false);

  const exportPng = () => {
    setBusy(true);
    try {
      const W = 1200;
      const H = 630;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // Dark obsidian background + subtle grid
      ctx.fillStyle = "#090d16";
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "rgba(30, 41, 59, 0.55)";
      ctx.lineWidth = 1;
      for (let x = 0; x <= W; x += 60) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = 0; y <= H; y += 60) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }

      // Top accent border
      ctx.fillStyle = "#10b981";
      ctx.fillRect(0, 0, W, 6);

      // Header branding
      ctx.fillStyle = "#10b981";
      ctx.font = "bold 18px system-ui, -apple-system, sans-serif";
      ctx.fillText("EXITREALITY · SOLANA EXIT-LIQUIDITY FORENSICS", 48, 52);

      ctx.fillStyle = "#f8fafc";
      ctx.font = "900 54px system-ui, -apple-system, sans-serif";
      ctx.fillText(`$${symbol}`, 48, 114);

      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 24px system-ui, -apple-system, sans-serif";
      const subLine = `${fmtPrice(priceUsd)}  ·  Paper FDV ${compactUsd(fdvUsd)}  ·  Mint ${mint.slice(0, 6)}…${mint.slice(-4)}`;
      ctx.fillText(subLine, 48, 150);

      // Hero stat cards (3 boxes)
      const boxes = [
        {
          title: "PAPER FDV ÷ ≤5% EXIT CAPACITY",
          val:
            intel?.paperToExitMultiple != null
              ? `${intel.paperToExitIsUpperBound ? "≤ " : ""}${Math.round(intel.paperToExitMultiple).toLocaleString()}×`
              : "—",
          sub:
            intel?.exitCapacity5PctUsd != null
              ? `≤5% exit: ${intel.paperToExitIsUpperBound ? "≥ " : ""}${compactUsd(intel.exitCapacity5PctUsd)} (${intel.exitableFdvPct5 != null ? `${intel.paperToExitIsUpperBound ? "≥ " : ""}${intel.exitableFdvPct5.toFixed(2)}% FDV` : ""})`
              : "Below minimum probe",
          color: "#34d399",
        },
        {
          title: "MULTI-POOL TRACKED LIQUIDITY",
          val: fragility ? compactUsd(fragility.totalTrackedReserveUsd) : "—",
          sub: fragility
            ? `${fragility.poolCount} pools · ${fragility.dexCount} DEXes · top pool ${fragility.topPoolSharePct != null ? fmtPct(fragility.topPoolSharePct, 1) : "—"}`
            : "CoinGecko pools",
          color: "#38bdf8",
        },
        {
          title: "LOCKED LP & PULL EXPOSURE",
          val:
            fragility?.topPoolPullStress.lockedLiquidityPct != null
              ? fmtPct(fragility.topPoolPullStress.lockedLiquidityPct, fragility.topPoolPullStress.lockedLiquidityPct < 0.01 ? 4 : 2)
              : "—",
          sub: fragility?.topPoolPullStress.effectivelyUnlocked
            ? `Unlocked top pool = ${fragility.topPoolPullStress.pctTrackedLiquidityLost != null ? fmtPct(fragility.topPoolPullStress.pctTrackedLiquidityLost, 1) : "—"} of tracked LP`
            : "Top pool locked share (CoinGecko)",
          color: fragility?.topPoolPullStress.effectivelyUnlocked ? "#f87171" : "#e2e8f0",
        },
      ];

      boxes.forEach((b, idx) => {
        const bx = 48 + idx * 376;
        const by = 184;
        ctx.fillStyle = "#111827";
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(bx, by, 352, 134, 14);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#94a3b8";
        ctx.font = "700 13px system-ui, -apple-system, sans-serif";
        ctx.fillText(b.title, bx + 20, by + 30);

        ctx.fillStyle = b.color;
        ctx.font = "900 38px system-ui, -apple-system, sans-serif";
        ctx.fillText(b.val, bx + 20, by + 82);

        ctx.fillStyle = "#cbd5e1";
        ctx.font = "500 15px system-ui, -apple-system, sans-serif";
        ctx.fillText(b.sub, bx + 20, by + 112);
      });

      // Bottom-left: Live Jupiter v2 Sell Quotes
      ctx.fillStyle = "#111827";
      ctx.strokeStyle = "#334155";
      ctx.beginPath();
      ctx.roundRect(48, 344, 540, 210, 14);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.font = "700 14px system-ui, -apple-system, sans-serif";
      ctx.fillText("LIVE QUOTE-ONLY EXIT SIMULATION (JUPITER SWAP API V2)", 68, 376);

      rows.slice(0, 3).forEach((r, idx) => {
        const ry = 420 + idx * 44;
        ctx.fillStyle = "#f8fafc";
        ctx.font = "700 22px system-ui, -apple-system, sans-serif";
        ctx.fillText(`Sell ${fmtUsd(r.sizeUsd, 0)}`, 68, ry);

        ctx.fillStyle = "#34d399";
        ctx.fillText(`→ ${fmtUsd(r.outUsd)}`, 230, ry);

        ctx.fillStyle = r.executionShortfallPct >= 2 ? "#f87171" : r.executionShortfallPct > 0 ? "#fbbf24" : "#34d399";
        ctx.font = "700 20px system-ui, -apple-system, sans-serif";
        ctx.fillText(`${r.executionShortfallPct > 0 ? "+" : ""}${fmtPct(r.executionShortfallPct)}`, 430, ry);
      });

      // Bottom-right: Mini Live Exit Curve
      ctx.fillStyle = "#111827";
      ctx.strokeStyle = "#334155";
      ctx.beginPath();
      ctx.roundRect(612, 344, 540, 210, 14);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#94a3b8";
      ctx.font = "700 14px system-ui, -apple-system, sans-serif";
      ctx.fillText("LIVE ROUTED EXIT SHORTFALL CURVE ($250 → $200K)", 632, 376);

      const sortedP = [...probes].sort((a, b) => a.sizeUsd - b.sizeUsd);
      if (sortedP.length >= 2) {
        const cx0 = 648;
        const cw = 476;
        const cy0 = 398;
        const ch = 122;
        const lo = Math.log10(sortedP[0].sizeUsd);
        const hi = Math.log10(sortedP[sortedP.length - 1].sizeUsd);
        const maxS = Math.max(5, ...sortedP.map((p) => p.executionShortfallPct * 1.15));

        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx0, cy0 + ch);
        ctx.lineTo(cx0 + cw, cy0 + ch);
        ctx.stroke();

        ctx.strokeStyle = "#34d399";
        ctx.lineWidth = 3;
        ctx.beginPath();
        sortedP.forEach((p, i) => {
          const px = cx0 + ((Math.log10(p.sizeUsd) - lo) / Math.max(0.01, hi - lo)) * cw;
          const py = cy0 + ch - (Math.max(0, Math.min(maxS, p.executionShortfallPct)) / maxS) * ch;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        sortedP.forEach((p) => {
          const px = cx0 + ((Math.log10(p.sizeUsd) - lo) / Math.max(0.01, hi - lo)) * cw;
          const py = cy0 + ch - (Math.max(0, Math.min(maxS, p.executionShortfallPct)) / maxS) * ch;
          ctx.fillStyle = p.executionShortfallPct >= 2 ? "#f87171" : "#34d399";
          ctx.beginPath();
          ctx.arc(px, py, 5, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // Footer attribution (mandatory CoinGecko credit + live URL + timestamp)
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "700 16px system-ui, -apple-system, sans-serif";
      ctx.fillText("Data by CoinGecko API  ·  Jupiter Swap API v2 (quote-only)  ·  Solana RPC", 48, 594);

      ctx.fillStyle = "#34d399";
      ctx.textAlign = "right";
      ctx.fillText(`exitreality.vercel.app  ·  ${fetchedAt ? fetchedAt.slice(0, 16).replace("T", " ") + " UTC" : "Live"}`, W - 48, 594);
      ctx.textAlign = "left";

      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = `exitreality-${symbol.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.png`;
      a.click();
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`btn border-emerald-500/40 text-emerald-300 hover:border-emerald-400 whitespace-nowrap ${compact ? "!min-h-9 !px-3 !py-1.5 text-xs" : ""}`}
      onClick={exportPng}
      disabled={busy || rows.length === 0}
      title="Download a 1200×630 shareable PNG card for X, newsletters, or research briefs"
    >
      {busy ? "Rendering…" : compact ? "⬇ Share PNG" : "⬇ Share Card (.png)"}
    </button>
  );
}
