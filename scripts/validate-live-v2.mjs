// Live validation v2 — CoinGecko Onchain API (Demo or Pro), Jupiter v2, Solana RPC.
// NEVER prints the API key. Only key length / presence.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = {};
for (const line of readFileSync(path.join(ROOT, ".env.local"), "utf8").split("\n")) {
  if (line.includes("=") && !line.trim().startsWith("#")) {
    const [k, ...rest] = line.split("=");
    env[k.trim()] = rest.join("=").trim();
  }
}
const CG = env.COINGECKO_API_KEY || "";
const RPC = env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
const JUP = env.JUPITER_API_KEY || "";
const JUP_H = JUP ? { "x-api-key": JUP } : {};
const JUP_SPACING_MS = JUP ? 1100 : 2100;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const CG_PLAN = (env.COINGECKO_API_PLAN || "pro").toLowerCase();
const CG_BASE = CG_PLAN === "demo" ? "https://api.coingecko.com/api/v3" : "https://pro-api.coingecko.com/api/v3";
const CG_HEADER = CG_PLAN === "demo" ? "x-cg-demo-api-key" : "x-cg-pro-api-key";
const TOKENS = {
  STONK: { mint: "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx", decimals: 9 },
  BONK: { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5 },
  JUP: { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, headers = {}, timeoutMs = 25000) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers, signal: ctrl.signal });
    const body = await r.json().catch(() => null);
    return { status: r.status, ms: Date.now() - t0, body };
  } finally {
    clearTimeout(t);
  }
}
async function postJson(url, payload, timeoutMs = 25000) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const body = await r.json().catch(() => null);
    return { status: r.status, ms: Date.now() - t0, body };
  } finally {
    clearTimeout(t);
  }
}

const out = {
  validated_at_utc: new Date().toISOString(),
  coingecko: { key_present: Boolean(CG), key_length: CG.length },
  jupiter: { key_present: Boolean(JUP), key_length: JUP.length, spacing_ms: JUP_SPACING_MS },
  solana: {},
  tokens: {},
};
const cgH = { [CG_HEADER]: CG };

// 1. Ping
try {
  const { status, ms, body } = await getJson(`${CG_BASE}/ping`, cgH);
  out.coingecko.ping = { status, ms, body };
} catch (e) {
  out.coingecko.ping = { error: String(e) };
}

// 2. Token data (non-/info endpoint) + pools + pool detail + trades + holders probe
for (const [sym, { mint, decimals }] of Object.entries(TOKENS)) {
  const rec = { mint, decimals_expected: decimals };
  try {
    const { status, ms, body } = await getJson(
      `${CG_BASE}/onchain/networks/solana/tokens/${mint}`,
      cgH
    );
    const a = body?.data?.attributes || {};
    rec.token = {
      status, ms, name: a.name, symbol: a.symbol,
      price_usd: a.price_usd, fdv_usd: a.fdv_usd, market_cap_usd: a.market_cap_usd,
      total_supply: a.total_supply, decimals_from_api: a.decimals,
      price_change_24h: a.price_change_percentage?.h24,
      volume_24h: a.volume_usd?.h24,
    };
  } catch (e) {
    rec.token = { error: String(e) };
  }
  await sleep(400);
  try {
    const { status, ms, body } = await getJson(
      `${CG_BASE}/onchain/networks/solana/tokens/${mint}/pools?page=1`,
      cgH
    );
    rec.pools = {
      status, ms,
      top: (body?.data || []).slice(0, 3).map((p) => {
        const pa = p.attributes || {};
        return {
          id: p.id, name: pa.name,
          dex: p.relationships?.dex?.data?.id ?? pa.dex_id ?? null,
          reserve_usd: pa.reserve_in_usd, volume_24h: pa.volume_usd?.h24,
          price_change_24h: pa.price_change_percentage?.h24,
          pool_created_at: pa.pool_created_at,
          locked_liquidity_percentage: pa.locked_liquidity_percentage,
          txns_24h: pa.transactions?.h24,
          fdv_usd: pa.fdv_usd, market_cap_usd: pa.market_cap_usd,
        };
      }),
    };
    const topPool = (body?.data || [])[0];
    if (topPool) {
      rec.top_pool_id = topPool.id;
      const poolAddress = String(topPool.id).replace(/^solana_/, "");
      await sleep(400);
      const d = await getJson(`${CG_BASE}/onchain/networks/solana/pools/${poolAddress}`, cgH);
      const da = d.body?.data?.attributes || {};
      rec.pool_detail = {
        status: d.status, ms: d.ms,
        reserve_usd: da.reserve_in_usd, volume_24h: da.volume_usd?.h24,
        locked_liquidity_percentage: da.locked_liquidity_percentage,
        pool_created_at: da.pool_created_at, name: da.name,
        token_price_usd: da.token_price_usd, base_token_price_usd: da.base_token_price_usd,
        quote_token_price_usd: da.quote_token_price_usd,
        txns_24h: da.transactions?.h24,
      };
      await sleep(400);
      const tr = await getJson(`${CG_BASE}/onchain/networks/solana/pools/${poolAddress}/trades`, cgH);
      rec.trades = {
        status: tr.status, ms: tr.ms, count: (tr.body?.data || []).length,
        sample: (tr.body?.data || []).slice(0, 3).map((t) => t.attributes || {}),
      };
    }
  } catch (e) {
    rec.pools = { error: String(e) };
  }
  await sleep(400);
  if (CG_PLAN === "demo") {
    rec.holders = {
      status: "skipped",
      note: "top_holders requires Analyst plan or above; Demo credential — no unsupported probe",
    };
  } else {
    try {
      const h = await getJson(
        `${CG_BASE}/onchain/networks/solana/tokens/${mint}/top_holders?holders=10`,
        cgH
      );
      rec.holders = {
        status: h.status, ms: h.ms,
        note: h.status === 200 ? "available" : "unavailable",
        count: Array.isArray(h.body?.data?.attributes?.holders)
          ? h.body.data.attributes.holders.length
          : 0,
      };
    } catch (e) {
      rec.holders = { error: String(e) };
    }
  }
  out.tokens[sym] = rec;
  await sleep(400);
}

// 3. Jupiter v2 quotes for the 3 sizes (price from token endpoint above)
for (const [sym, { mint, decimals }] of Object.entries(TOKENS)) {
  const price = parseFloat(out.tokens[sym]?.token?.price_usd || "0");
  out.jupiter[sym] = { price_used: price || null };
  if (price > 0) {
    for (const usd of [1000, 10000, 50000]) {
      const amountAtomic = Math.floor((usd / price) * 10 ** decimals);
      try {
        const { status, ms, body } = await getJson(
          `https://api.jup.ag/swap/v2/order?inputMint=${mint}&outputMint=${USDC}&amount=${amountAtomic}&slippageBps=50`,
          JUP_H
        );
        const outAmt = Number(body?.outAmount || 0);
        const outUsd = outAmt / 1e6;
        out.jupiter[sym][`$${usd}`] = {
          status, ms, in_amount_atomic: amountAtomic,
          out_amount_usdc_atomic: outAmt, out_usd: outUsd,
          priceImpactPct: body?.priceImpactPct, feeBps: body?.feeBps,
          router: body?.router, transaction: body?.transaction ?? null,
          realised_loss_pct: ((outUsd - usd) / usd) * 100,
        };
      } catch (e) {
        out.jupiter[sym][`$${usd}`] = { error: String(e) };
      }
      await sleep(JUP_SPACING_MS); // keyed 1.1s / keyless 2.1s
    }
  }
}

// 4. Solana RPC getTokenSupply for STONK + BONK
for (const sym of ["STONK", "BONK"]) {
  try {
    const { status, ms, body } = await postJson(RPC, {
      jsonrpc: "2.0", id: 1, method: "getTokenSupply", params: [TOKENS[sym].mint],
    });
    out.solana[`getTokenSupply_${sym}`] = { status, ms, result: body?.result };
  } catch (e) {
    out.solana[`getTokenSupply_${sym}`] = { error: String(e) };
  }
}

writeFileSync(path.join(ROOT, "validation-live.json"), JSON.stringify(out, null, 2));
// Print summary WITHOUT the key
const summary = JSON.parse(JSON.stringify(out));
console.log(JSON.stringify(summary, null, 2).slice(0, 9000));
console.log("WROTE", path.join(ROOT, "validation-live.json"));
