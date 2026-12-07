// P1 research brief: pure Markdown builder, no I/O. Every number comes from
// the input data; a missing section is written as "not available in this brief".
import type { CompareData } from "./compare";
import type { WalletData } from "./wallet";
import type { ConcentrationData } from "./concentration";
import type { ExitData } from "./exit";
import type { AnalyzeData } from "./analyze";
import {
  fmtPrice,
  fmtDateTime,
  shortfallLabel,
  fmtUsdAdaptive,
} from "./math";

export interface BriefInput {
  title: string;
  generatedAt: string;
  primaryMint: string;
  primarySymbol: string;
  compare?: CompareData | null;
  wallet?: WalletData | null;
  concentration?: ConcentrationData | null;
  exit?: ExitData | null;
  analyze?: AnalyzeData | null;
}

function fmtUsd(n: number | null | undefined, dp = 2): string {
  if (n == null || !Number.isFinite(n)) return "n/a";
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function fmtUsd0(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "n/a";
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}
function fmtPct(n: number | null | undefined, dp = 2): string {
  if (n == null || !Number.isFinite(n)) return "n/a";
  return n.toFixed(dp) + "%";
}
function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "n/a";
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function buildBriefMarkdown(input: BriefInput): string {
  const { title, generatedAt, primaryMint, primarySymbol } = input;
  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`Generated: ${fmtDateTime(generatedAt)}`);
  lines.push(`Primary token: ${primarySymbol} (\`${primaryMint}\`)`);
  lines.push("Data by [CoinGecko API](https://www.coingecko.com/en/api).");
  lines.push("");

  // --- Primary token snapshot ---
  lines.push("## Primary token snapshot");
  lines.push("");
  if (input.analyze) {
    const a = input.analyze;
    lines.push(`- Symbol: ${a.symbol} — ${a.name}`);
    lines.push(`- Price: ${fmtPrice(a.token.priceUsd)}`);
    lines.push(`- FDV: ${fmtUsd0(a.token.fdvUsd)}`);
    lines.push(`- Market cap: ${fmtUsd0(a.token.marketCapUsd)}`);
    lines.push(`- 24h volume: ${fmtUsd0(a.token.volume24hUsd)}`);
    lines.push(`- Top-pool reserve: ${fmtUsd0(a.topPool?.reserveUsd ?? null)}`);
    lines.push(`- Top-pool locked liquidity: ${a.topPool?.lockedLiquidityPct != null ? fmtPct(a.topPool.lockedLiquidityPct, a.topPool.lockedLiquidityPct > 0 && a.topPool.lockedLiquidityPct < 0.01 ? 4 : 2) : "n/a"}`);
    lines.push(`- Decimals: ${a.decimals ?? "n/a"}`);
    lines.push(`- Source: ${a.source}; fetched at ${a.fetchedAt}`);
  } else if (input.exit) {
    const e = input.exit;
    lines.push(`- Symbol: ${e.symbol}`);
    lines.push(`- Price: ${fmtPrice(e.priceUsd)}`);
    lines.push(`- Top-pool reserve: ${fmtUsd0(e.topPoolReserveUsd)}`);
    lines.push(`- Source: ${e.source}; fetched at ${e.fetchedAt}`);
  } else {
    lines.push("not available in this brief");
  }
  lines.push("");

  // --- Exit ladder (primary mint) ---
  lines.push("## Exit ladder (primary token)");
  lines.push("");
  if (input.exit) {
    const e = input.exit as any;
    lines.push(`Price (reference): ${fmtPrice(e.priceUsd)} per ${e.symbol}.`);
    lines.push("");
    lines.push("| Size (USD) | Proceeds (USD) | Execution shortfall |");
    lines.push("| --- | --- | --- |");
    for (const r of e.rows ?? []) {
      const shortfall =
        typeof r.executionShortfallPct === "number" ? r.executionShortfallPct : null;
      lines.push(`| ${fmtUsd0(r.sizeUsd)} | ${fmtUsd(r.outUsd)} | ${fmtPct(shortfall)} (${shortfallLabel(shortfall)}) |`);
    }
    lines.push("");
    // Ladder: contract shape {thresholdPct, sizeUsd, kind, basis,
    // maxTestedUsd, probesUsed, verifiedAtUsd}.
    const ladder = Array.isArray(e.ladder) ? e.ladder : [];
    if (ladder.length > 0) {
      lines.push("Max sell size by shortfall threshold:");
      for (const entry of ladder) {
        const size = entry.sizeUsd ?? null;
        const kind = entry.kind ? ` (${entry.kind})` : "";
        lines.push(`- ≤${entry.thresholdPct}% shortfall: ${size != null ? fmtUsd0(size) : "n/a"}${kind}${entry.basis ? ` — ${entry.basis}` : ""}`);
      }
      lines.push(`- Largest size probed: ${fmtUsd0(e.maxTestedUsd ?? null)} (${(e.probes ?? []).length} probes).`);
    }
    if (e.note) lines.push("", `Note: ${e.note}`);
  } else {
    lines.push("not available in this brief");
  }
  lines.push("");

  // --- Comparison ---
  lines.push("## Cross-token comparison");
  lines.push("");
  if (input.compare && input.compare.tokens.length > 0) {
    const c = input.compare;
    const sizes = c.sizes;
    lines.push(`| Token | Price | FDV | 24h volume | Top-pool reserve | ${sizes.map((s) => `${fmtUsd0(s)} shortfall`).join(" | ")} |`);
    lines.push(`| --- | --- | --- | --- | --- | ${sizes.map(() => "---").join(" | ")} |`);
    for (const t of c.tokens) {
      const cells = sizes.map((s) => {
        const row = t.rows.find((r) => r.sizeUsd === s);
        return row ? `${fmtPct(row.executionShortfallPct)} (${fmtUsd(row.outUsd)})` : "n/a";
      });
      lines.push(`| ${t.symbol} | ${fmtPrice(t.priceUsd)} | ${fmtUsd0(t.fdvUsd)} | ${fmtUsd0(t.volume24hUsd)} | ${fmtUsd0(t.topPoolReserveUsd)} | ${cells.join(" | ")} |`);
    }
    lines.push("");
    lines.push("Cheapest exit per size:");
    for (const cb of c.cheapestBySize) {
      lines.push(`- ${fmtUsd0(cb.sizeUsd)}: ${cb.symbol} — ${fmtPct(cb.executionShortfallPct)} shortfall, ${fmtUsd(cb.outUsd)} proceeds.`);
    }
    if (c.failed.length > 0) {
      lines.push("");
      lines.push("Failed (no rows fabricated):");
      for (const f of c.failed) lines.push(`- \`${f.mint}\`: ${f.error}`);
    }
    if (c.insights.length > 0) {
      lines.push("");
      lines.push("Insights:");
      for (const i of c.insights) lines.push(`- ${i}`);
    }
  } else {
    lines.push("not available in this brief");
  }
  lines.push("");

  // --- Wallet ---
  lines.push("## Wallet exit analysis");
  lines.push("");
  if (input.wallet) {
    const w = input.wallet;
    lines.push(`Wallet: \`${w.address}\``);
    lines.push(`Total valued: ${fmtUsd(w.totals.totalValueUsd)} across ${w.totals.holdingCount} priced holding(s) of ${w.totals.discoveredCount} discovered.`);
    lines.push(`Existing USDC (nominal, not quoted): ${fmtUsdAdaptive(w.totals.existingStablecoinUsd)}; simulated sale proceeds: ${fmtUsd(w.totals.simulatedProceedsUsd)}; realizable total: ${fmtUsd(w.totals.totalProceedsUsd)}.`);
    lines.push(`Total shortfall: ${w.totals.totalShortfallPct == null ? "n/a (no covered holdings)" : `${fmtPct(w.totals.totalShortfallPct)} on covered value ${fmtUsd(w.totals.coveredValueUsd)}`}; total valued: ${fmtUsd(w.totals.totalValueUsd)}; market quote coverage: ${w.totals.quotedCount} holding(s) (${fmtPct(w.coverage.quoteCoveragePctOfMarketValue, 3)} of priced market value).`);
    lines.push(`Coverage: ${w.coverage.accountsScanned} token account(s), ${w.coverage.mintsFound} mint(s), ${w.coverage.pricingOmittedCount} beyond the pricing bound, ${w.coverage.quoteOmittedCount} market holding(s) not quoted; native SOL excluded.`);
    lines.push("");
    if (w.holdings.length > 0) {
      lines.push("| Token | Balance | Price | Value (USD) | Proceeds (USD) | Shortfall | Status / route |");
      lines.push("| --- | --- | --- | --- | --- | --- | --- |");
      for (const h of w.holdings) {
        lines.push(`| ${h.symbol} | ${h.isStablecoin ? h.balanceUi.toLocaleString("en-US", { maximumSignificantDigits: 6 }) : fmtNum(h.balanceUi)} | ${fmtPrice(h.priceUsd)} | ${h.isStablecoin ? fmtUsdAdaptive(h.valueUsd) : fmtUsd(h.valueUsd)} | ${h.isStablecoin ? fmtUsdAdaptive(h.outUsd) : h.outUsd != null ? fmtUsd(h.outUsd) : "n/a"} | ${fmtPct(h.executionShortfallPct)} | ${h.isStablecoin ? "stablecoin-nominal" : h.route} |`);
      }
    } else {
      lines.push("No priced holdings found in this wallet.");
    }
    if (w.issues.length > 0) {
      lines.push("");
      lines.push("Disclosed partial coverage (never counted as zero):");
      for (const u of w.issues) lines.push(`- \`${u.mint}\`${u.symbol ? ` (${u.symbol})` : ""}: ${u.reason}${u.retryable ? " (retryable)" : ""}`);
    }
    lines.push("");
    lines.push(`Note: ${w.note}`);
  } else {
    lines.push("not available in this brief");
  }
  lines.push("");

  // --- Concentration ---
  lines.push("## Holder concentration");
  lines.push("");
  if (input.concentration) {
    const k = input.concentration;
    const unit = k.sourceKind === "coingecko-top-holders" ? "holder" : "token account";
    lines.push(`- Source: ${k.source}`);
    lines.push(`- Top 1 ${unit}: ${fmtPct(k.top1SharePct)} of supply`);
    lines.push(`- Top 3 ${unit}s: ${fmtPct(k.top3SharePct)} of supply`);
    lines.push(`- Top 5 ${unit}s: ${fmtPct(k.top5SharePct)} of supply`);
    lines.push(`- Top 10 ${unit}s: ${fmtPct(k.top10SharePct)} of supply`);
    lines.push(`- Total supply: ${fmtNum(k.totalSupplyUi)} tokens`);
    lines.push("");
    if (k.accounts.length > 0) {
      lines.push(`| # | ${k.sourceKind === "coingecko-top-holders" ? "Wallet address / label" : "Token account"} | Balance | Share of supply |`);
      lines.push("| --- | --- | --- | --- |");
      k.accounts.forEach((a, i) => {
        const label = a.label ? ` (${a.label})` : "";
        lines.push(`| ${a.rank || i + 1} | \`${a.address}\`${label} | ${fmtNum(a.uiAmount)} | ${fmtPct(a.sharePctOfSupply)} |`);
      });
    } else {
      lines.push("Largest-account data is unavailable; no concentration shares are reported.");
    }
    lines.push("");
    // `k.note` already contains the ownership caveat; do not duplicate it.
    lines.push(`Note: ${k.note}`);
  } else {
    lines.push("not available in this brief");
  }
  lines.push("");

  // --- Methodology ---
  lines.push("## Methodology");
  lines.push("");
  lines.push("- Execution shortfall is (inUsd − outUsd) / inUsd × 100. Positive means the exit costs that much versus the reference (spot) price; negative means a price improvement; zero means at the reference price.");
  lines.push("- Reference price is the CoinGecko spot price at fetch time; proceeds come from Jupiter Swap API v2 quote-only calls (GET /order without a taker, so no transaction is created, signed, or executed).");
  lines.push("- The Jupiter fee is already included in the quoted proceeds and is never subtracted again; net proceeds equal the quoted outUsd.");
  if (input.exit?.note) lines.push(`- Exit ladder: ${input.exit.note}`);
  lines.push("- Concentration prefers CoinGecko top_holders (Analyst+) and falls back to Solana RPC getTokenLargestAccounts; neither is a verified beneficial-ownership breakdown.");
  lines.push("- Wallet holdings come from Solana RPC getTokenAccountsByOwner (classic + Token-2022), priced through CoinGecko tokens/multi batch data; existing USDC is counted at nominal value and is never quoted. Up to 100 mints are priced and the 10 largest market holdings are quoted in full via Jupiter.");
  lines.push("");

  // --- Limitations ---
  lines.push("## Limitations");
  lines.push("");
  lines.push("- Quotes are not executed transactions; prices are point-in-time and can move between fetch and any real trade.");
  lines.push("- CoinGecko top_holders requires Analyst+ and is Beta; Demo keys get an explicit unavailable reason, so no holder breakdown is fabricated.");
  lines.push("- Concentration is not a verified beneficial-ownership breakdown: one owner can control several token accounts and program/liquidity-vault accounts may have unknown owners.");
  lines.push("- Wallet coverage is explicitly bounded: up to 100 mints priced and at most 10 market holdings quoted; unpriced, rate-limited, timed-out, no-route, decimals-conflict and omitted holdings are disclosed and excluded from proceeds/shortfall totals, never treated as zero. Native SOL is outside the SPL-token scan.");
  lines.push("- Exit sizes above the quoted range are not extrapolated.");
  lines.push("");

  // --- Sources ---
  lines.push("## Sources");
  lines.push("");
  lines.push("- Data by [CoinGecko API](https://www.coingecko.com/en/api): https://docs.coingecko.com");
  lines.push("- Jupiter Swap API v2: https://api.jup.ag/swap/v2");
  lines.push("- Solana RPC: https://api.mainnet-beta.solana.com");
  lines.push("");

  return lines.join("\n");
}
