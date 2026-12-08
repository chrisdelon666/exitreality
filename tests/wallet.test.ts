// P0 wallet correctness regression tests. Pure/injected dependencies only:
// no network, no live RPC, no Jupiter.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./resolve-ts-hooks.mjs", import.meta.url);
const { analyzeWallet, classifyWalletError } = await import("../lib/wallet.ts");
const { USDC_MINT } = await import("../lib/tokens.ts");

const ADDRESS = "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx";

function account(mint, atomic, decimals) {
  return {
    mint,
    owner: ADDRESS,
    tokenAmount: { amount: String(atomic), decimals, uiAmount: Number(atomic) / 10 ** decimals },
  };
}

function deps({ accounts, tokens, quote, batchError } = {}) {
  const calls = { quotes: [], batches: [] };
  return {
    calls,
    getAccounts: async () => ({
      accounts: accounts ?? [],
      scanTruncated: false,
      accountCount: (accounts ?? []).length,
    }),
    getTokenBatch: async (mints) => {
      calls.batches.push(mints);
      if (batchError) throw batchError;
      return tokens ?? [];
    },
    quote: async (mint, amount, slippage) => {
      calls.quotes.push({ mint, amount: String(amount), slippage });
      return quote ? quote(mint, amount, slippage) : {
        outUsd: 99,
        router: "test",
        feeBps: 10,
        inAmountAtomic: String(amount),
        outAmountAtomic: "99000000",
        priceImpactPct: 0,
        platformFeeBps: 10,
        feeMint: USDC_MINT,
        outAmountField: "outAmount",
        transaction: null,
        slippageBps: 50,
      };
    },
  };
}

test("wallet P0: 5,000 USDC is nominal USDC, never USDC->USDC quoted, no shortfall", async () => {
  const d = deps({ accounts: [account(USDC_MINT, 5_000_000_000n, 6)], tokens: [] });
  const w = await analyzeWallet(ADDRESS, d);
  const usdc = w.holdings.find((h) => h.mint === USDC_MINT);
  assert.ok(usdc, "USDC holding must be present");
  assert.equal(usdc.route, "stablecoin");
  assert.equal(usdc.pricingStatus, "stablecoin-nominal");
  assert.equal(usdc.balanceUi, 5000);
  assert.equal(usdc.valueUsd, 5000);
  assert.equal(usdc.outUsd, 5000);
  assert.equal(usdc.executionShortfallPct, 0);
  assert.equal(usdc.feeBps, 0);
  assert.equal(d.calls.quotes.length, 0, "must not request a USDC->USDC quote");
  assert.equal(w.totals.existingStablecoinUsd, 5000);
  assert.equal(w.totals.simulatedProceedsUsd, 0);
  assert.equal(w.totals.totalProceedsUsd, 5000);
  assert.equal(w.totals.coveredValueUsd, 5000);
  assert.equal(w.totals.totalShortfallPct, 0);
  assert.equal(w.complete, true);
});

test("wallet P0: no silent truncation at 25 mints; a high-value 30th holding is priced and quoted", async () => {
  const accounts = [];
  const tokens = [];
  for (let i = 0; i < 30; i++) {
    const mint = `mint-${String(i).padStart(2, "0")}`;
    const isHigh = i === 29;
    accounts.push(account(mint, isHigh ? 10_000_000_000n : 1_000_000_000n, 9));
    tokens.push({
      mint,
      symbol: `T${i}`,
      name: `Token ${i}`,
      decimals: 9,
      priceUsd: isHigh ? 100 : 1,
    });
  }
  const d = deps({
    accounts,
    tokens,
    quote: (mint, amount) => {
      const value = Number(amount) / 1e9 * (mint === "mint-29" ? 100 : 1);
      return {
        outUsd: value * 0.99,
        router: "test",
        feeBps: 10,
        inAmountAtomic: String(amount),
        outAmountAtomic: "1",
        priceImpactPct: 0,
        platformFeeBps: 10,
        feeMint: USDC_MINT,
        outAmountField: "outAmount",
        transaction: null,
        slippageBps: 50,
      };
    },
  });
  const w = await analyzeWallet(ADDRESS, d);
  assert.equal(d.calls.batches[0].length, 30, "all 30 mints must be sent for pricing");
  assert.equal(w.holdings.length, 30, "no pre-valuation 25-mint truncation");
  const high = w.holdings.find((h) => h.mint === "mint-29");
  assert.ok(high);
  assert.equal(high.valueUsd, 1000);
  assert.equal(high.route, "ok");
  assert.ok(d.calls.quotes.some((q) => q.mint === "mint-29"), "high-value 30th holding must be quoted");
  assert.equal(w.totals.pricingOmittedCount, 0);
  assert.equal(w.totals.quoteOmittedCount, 20);
  assert.equal(w.totals.coveredValueUsd, 1009);
  assert.ok(Math.abs(w.totals.totalShortfallPct - 1) < 1e-9, "partial-quote shortfall must use covered value, not total priced value");
});

test("wallet P0: CoinGecko/RPC decimals conflict excludes the holding from value and quotes", async () => {
  const mint = "conflict-mint";
  const d = deps({
    accounts: [account(mint, 1_000_000, 6)],
    tokens: [{ mint, symbol: "BAD", name: "Bad decimals", decimals: 9, priceUsd: 2 }],
  });
  const w = await analyzeWallet(ADDRESS, d);
  const h = w.holdings.find((x) => x.mint === mint);
  assert.ok(h);
  assert.equal(h.route, "decimals-conflict");
  assert.equal(h.valueUsd, null);
  assert.equal(h.outUsd, null);
  assert.equal(w.totals.totalValueUsd, 0);
  assert.equal(d.calls.quotes.length, 0);
  assert.ok(w.issues.some((i) => i.kind === "decimals-conflict" && i.mint === mint));
  assert.equal(w.complete, false);
});

test("wallet P0: 429/timeout/5xx are transient, never counted as zero or permanent unpriced", async () => {
  const mint = "transient-mint";
  const d = deps({
    accounts: [account(mint, 1_000_000_000n, 9)],
    batchError: Object.assign(new Error("rate limited"), { status: 429 }),
  });
  const w = await analyzeWallet(ADDRESS, d);
  const h = w.holdings.find((x) => x.mint === mint);
  assert.ok(h);
  assert.equal(h.route, "pricing-unavailable");
  assert.equal(h.pricingStatus, "temporarily-unavailable");
  assert.equal(h.valueUsd, null);
  assert.equal(w.totals.totalValueUsd, 0);
  assert.ok(w.issues.some((i) => i.kind === "rate-limit" && i.retryable === true));
  assert.equal(w.complete, false);
});

test("wallet P0: genuine missing price and no-route quote are reported honestly", async () => {
  const missing = "missing-price-mint";
  const noRoute = "no-route-mint";
  const d = deps({
    accounts: [account(missing, 1_000_000_000n, 9), account(noRoute, 2_000_000_000n, 9)],
    tokens: [
      { mint: missing, symbol: "MISS", name: "Missing", decimals: 9, priceUsd: null },
      { mint: noRoute, symbol: "NOROUTE", name: "No route", decimals: 9, priceUsd: 3 },
    ],
    quote: () => { throw Object.assign(new Error("No route found for this swap"), { status: 404 }); },
  });
  const w = await analyzeWallet(ADDRESS, d);
  const m = w.holdings.find((x) => x.mint === missing);
  const n = w.holdings.find((x) => x.mint === noRoute);
  assert.equal(m.pricingStatus, "unpriced");
  assert.equal(m.valueUsd, null);
  assert.ok(w.issues.some((i) => i.kind === "missing-price" && i.mint === missing));
  assert.equal(n.route, "no-route");
  assert.equal(n.outUsd, null);
  assert.ok(w.issues.some((i) => i.kind === "no-route" && i.mint === noRoute));
  assert.equal(w.totals.totalValueUsd, 6);
  assert.equal(w.totals.totalProceedsUsd, 0);
  assert.equal(w.totals.coveredValueUsd, 0);
  assert.equal(w.totals.totalShortfallPct, null, "no covered holdings must yield null shortfall, not 100%");
});

test("wallet REG-01: aggregate shortfall uses covered value; quote errors are not 100% losses", async () => {
  const quoted = "quoted-mint";
  const noRoute = "no-route-mint";
  const timeout = "timeout-mint";
  const d = deps({
    accounts: [
      account(quoted, 6_000_000_000_000n, 9),
      account(noRoute, 2_500_000_000_000n, 9),
      account(timeout, 1_500_000_000_000n, 9),
    ],
    tokens: [
      { mint: quoted, symbol: "QUOTED", name: "Quoted", decimals: 9, priceUsd: 1 },
      { mint: noRoute, symbol: "NOROUTE", name: "No route", decimals: 9, priceUsd: 1 },
      { mint: timeout, symbol: "TIMEOUT", name: "Timeout", decimals: 9, priceUsd: 1 },
    ],
    quote: (mint, amount) => {
      if (mint === quoted) {
        return {
          outUsd: 5940,
          router: "test",
          feeBps: 10,
          inAmountAtomic: String(amount),
          outAmountAtomic: "5940000000",
          priceImpactPct: 0,
          platformFeeBps: 10,
          feeMint: USDC_MINT,
          outAmountField: "outAmount",
          transaction: null,
          slippageBps: 50,
        };
      }
      if (mint === noRoute) throw Object.assign(new Error("No route found for this swap"), { status: 404 });
      throw Object.assign(new Error("quote timed out"), { name: "TimeoutError" });
    },
  });
  const w = await analyzeWallet(ADDRESS, d);
  assert.equal(w.totals.totalValueUsd, 10000);
  assert.equal(w.totals.coveredValueUsd, 6000);
  assert.equal(w.totals.totalProceedsUsd, 5940);
  assert.ok(Math.abs(w.totals.totalShortfallPct - 1) < 1e-9, "6,000 covered / 5,940 proceeds must be 1%, not 40.6%");
  assert.equal(w.totals.quotedCount, 1);
  assert.ok(w.issues.some((i) => i.kind === "no-route" && i.mint === noRoute));
  assert.ok(w.issues.some((i) => i.kind === "timeout" && i.mint === timeout));
});

test("wallet error classifier distinguishes 429, timeout, 5xx, 4xx and no-route", () => {
  assert.equal(classifyWalletError(Object.assign(new Error("429"), { status: 429 })).kind, "rate-limit");
  assert.equal(classifyWalletError(Object.assign(new Error("timeout"), { name: "TimeoutError" })).kind, "timeout");
  assert.equal(classifyWalletError(Object.assign(new Error("503"), { status: 503 })).kind, "server-error");
  assert.equal(classifyWalletError(Object.assign(new Error("No route found"), { status: 404 })).kind, "no-route");
  assert.equal(classifyWalletError(Object.assign(new Error("bad request"), { status: 400 })).kind, "invalid-request");
});

test("wallet holdings are sorted with quoted & USDC rows before unpriced spam/dust", async () => {
  const dustMint = "dust-unpriced-mint";
  const quotedMint = "quoted-real-mint";
  const d = deps({
    accounts: [
      account(dustMint, 999_000_000n, 6),
      account(USDC_MINT, 50_000_000n, 6),
      account(quotedMint, 1_000_000_000_000n, 9),
    ],
    tokens: [
      { mint: quotedMint, symbol: "REAL", name: "Real Token", decimals: 9, priceUsd: 2 },
    ],
    quote: (_mint, amount) => ({
      outUsd: 1980,
      router: "metis",
      feeBps: 10,
      inAmountAtomic: String(amount),
      outAmountAtomic: "1980000000",
      priceImpactPct: 0,
      platformFeeBps: 10,
      feeMint: USDC_MINT,
      outAmountField: "outAmount",
      transaction: null,
      slippageBps: 50,
    }),
  });
  const w = await analyzeWallet(ADDRESS, d);
  assert.equal(w.holdings[0].mint, quotedMint, "quoted holding must appear first");
  assert.equal(w.holdings[1].mint, USDC_MINT, "nominal USDC must appear ahead of unpriced spam");
  assert.equal(w.holdings[2].mint, dustMint, "unpriced dust must be pushed to the bottom");
});
