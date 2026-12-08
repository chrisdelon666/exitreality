// Concentration semantics: holder endpoint preference, honest fallback, and
// removal of the mathematically incorrect "upper bound" claim.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./resolve-ts-hooks.mjs", import.meta.url);
const { getConcentration, HOLDER_OWNERSHIP_CAVEAT } = await import("../lib/concentration.ts");

const symbol = "TEST";
const analysis = { symbol, name: "Test", source: "fake" };

function deps({ holders, largest, supply = 1000 } = {}) {
  return {
    analyze: async () => analysis,
    getTopHolders: async () => holders ?? {
      available: false,
      holders: [],
      lastUpdatedAt: null,
      reason: "CoinGecko top_holders requires Analyst plan or above; the configured credential is Demo",
    },
    getLargestAccounts: async () => largest ?? null,
    getSupply: async () => ({ decimals: 9, uiAmount: supply, slot: 1 }),
  };
}

test("concentration: CoinGecko top_holders is preferred and labelled as wallet addresses, not owners", async () => {
  const data = await getConcentration("mint", deps({
    holders: {
      available: true,
      lastUpdatedAt: "2026-12-07T00:00:00Z",
      reason: null,
      holders: [
        { rank: 1, address: "w1", label: "Wallet 1", amount: "400", percentage: 40, valueUsd: 100 },
        { rank: 2, address: "w2", label: null, amount: "200", percentage: 20, valueUsd: 50 },
      ],
    },
  }));
  assert.equal(data.sourceKind, "coingecko-top-holders");
  assert.equal(data.coinGeckoHoldersAvailable, true);
  assert.equal(data.accounts[0].accountType, "wallet-address");
  assert.equal(data.accounts[0].beneficialOwnership, "unverified");
  assert.equal(data.top1SharePct, 40);
  assert.equal(data.top3SharePct, 60);
  assert.equal(data.coinGeckoLastUpdatedAt, "2026-12-07T00:00:00Z");
  assert.ok(data.note.includes("not a verified beneficial owner"));
  assert.ok(!data.note.includes("upper bound on owner concentration"));
});

test("concentration: Demo/unavailable endpoint falls back to raw token accounts with explicit reason", async () => {
  const data = await getConcentration("mint", deps({
    largest: {
      accounts: [
        { address: "acct1", uiAmount: 300, amount: "300", decimals: 9 },
        { address: "acct2", uiAmount: 100, amount: "100", decimals: 9 },
      ],
      totalSupplyUi: 1000,
      slot: 1,
    },
  }));
  assert.equal(data.sourceKind, "solana-rpc-token-accounts");
  assert.equal(data.coinGeckoHoldersAvailable, false);
  assert.ok(data.coinGeckoHoldersReason.includes("Analyst"));
  assert.equal(data.accounts[0].accountType, "token-account");
  assert.equal(data.accounts[0].ownerAuthority, null);
  assert.equal(data.top1SharePct, 30);
  assert.equal(data.top3SharePct, 40);
  assert.ok(data.note.includes("raw SPL token accounts"));
  assert.ok(data.note.includes("must not be read as an upper bound"));
  assert.ok(!data.note.includes("is an upper bound on owner concentration"));
});

test("concentration: no data is unavailable, never fabricated", async () => {
  const data = await getConcentration("mint", deps({ largest: null }));
  assert.equal(data.sourceKind, "unavailable");
  assert.deepEqual(data.accounts, []);
  assert.equal(data.top10SharePct, null);
  assert.ok(data.note.includes("nothing is estimated"));
});

test("concentration caveat is exported and explicitly rejects the upper-bound claim", () => {
  assert.ok(HOLDER_OWNERSHIP_CAVEAT.includes("must not be read as an upper bound"));
  assert.ok(HOLDER_OWNERSHIP_CAVEAT.includes("program or liquidity-vault accounts"));
});

test("concentration: separates LP-labeled vaults from largestNonLpHolder for whale exit stress", async () => {
  const data = await getConcentration(
    "mint",
    deps({
      holders: {
        available: true,
        lastUpdatedAt: "2026-12-08T05:00:00Z",
        reason: null,
        holders: [
          { rank: 1, address: "LpVault111", label: "LP", amount: "100000", percentage: 10, valueUsd: 5000000 },
          { rank: 2, address: "WhaleWallet222", label: null, amount: "60000", percentage: 6, valueUsd: 3000000 },
        ],
      },
    })
  );
  assert.equal(data.lpAccountCount, 1);
  assert.equal(data.largestNonLpHolder?.address, "WhaleWallet222");
  assert.equal(data.largestNonLpHolder?.valueUsd, 3000000);
});

test("concentration: preserves totalSupplyUi from analyze and marks transient enrichment errors incomplete", async () => {
  const data = await getConcentration("mint", {
    analyze: async () => ({ symbol: "TEST", name: "Test", source: "fake", totalSupplyUi: 750_000_000 } as any),
    getTopHolders: async () => ({
      available: true,
      lastUpdatedAt: "2026-12-08T05:00:00Z",
      reason: null,
      holders: [{ rank: 1, address: "W1", label: null, amount: "100", percentage: 1, valueUsd: 500 }],
    }),
    getHoldersChart: async () => ({
      available: false, days: 7, points: [], startHolders: null, endHolders: null,
      deltaHolders: null, deltaPct: null, reason: "HTTP 429", transientError: true,
    }),
    getLargestAccounts: async () => null,
    getSupply: async () => null,
  });
  assert.equal(data.totalSupplyUi, 750_000_000, "must preserve totalSupplyUi from single analyze RPC call");
  assert.equal(data.complete, false, "transient enrichment error must prevent caching as complete");
});
