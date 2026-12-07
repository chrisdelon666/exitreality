// Integration test: hits the RUNNING dev/prod server's API routes and asserts
// live behaviour. Expects BASE env var (default http://localhost:3000).
// Reads .env.local ONLY to assert the key never appears in any response body;
// the key is never printed.
// Usage: BASE=http://localhost:3000 node scripts/test-integration.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.BASE || "http://localhost:3000";
const env = {};
for (const line of readFileSync(path.join(ROOT, ".env.local"), "utf8").split("\n")) {
  if (line.includes("=")) {
    const [k, ...r] = line.split("=");
    env[k.trim()] = r.join("=").trim();
  }
}
const KEY = env.COINGECKO_API_KEY || "";
const STONK = "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

let pass = 0;
let fail = 0;
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  if (ok) { pass++; console.log(`PASS  ${name}${detail ? " — " + detail : ""}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? " — " + detail : ""}`); }
}

async function getJson(p) {
  const r = await fetch(BASE + p);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* leave null */ }
  return { status: r.status, text, json };
}

const t0 = Date.now();
try {
  // --- /api/analyze STONK ---
  const a = await getJson(`/api/analyze?mint=${STONK}`);
  check("analyze STONK status 200", a.status === 200, `HTTP ${a.status}`);
  check("analyze has data.price>0", a.json?.data?.token?.priceUsd > 0, `price=${a.json?.data?.token?.priceUsd}`);
  check("analyze STONK decimals = 9", a.json?.data?.decimals === 9, `decimals=${a.json?.data?.decimals}`);
  check("analyze decimals CG=RPC match", a.json?.data?.decimalsMatch === true, `match=${a.json?.data?.decimalsMatch}`);
  check("analyze has top pool with reserve>0", (a.json?.data?.topPool?.reserveUsd ?? 0) > 0, `reserve=${a.json?.data?.topPool?.reserveUsd}`);
  check("analyze has trades array", Array.isArray(a.json?.data?.topPool?.trades), `n=${a.json?.data?.topPool?.trades?.length}`);
  check("analyze source+timestamp present", Boolean(a.json?.source && a.json?.fetchedAt), a.json?.fetchedAt || "");
  check("analyze response contains no API key", KEY ? !a.text.includes(KEY) : true);

  // --- decimals for comparators ---
  for (const [sym, mint, dec] of [["BONK", BONK, 5], ["JUP", JUP, 6]]) {
    const r = await getJson(`/api/analyze?mint=${mint}`);
    check(`analyze ${sym} decimals = ${dec}`, r.json?.data?.decimals === dec, `decimals=${r.json?.data?.decimals}`);
  }

  // --- /api/exit STONK ---
  const e = await getJson(`/api/exit?mint=${STONK}&sizes=1000,10000,50000`);
  check("exit STONK status 200", e.status === 200, `HTTP ${e.status}`);
  const rows = e.json?.data?.rows || [];
  check("exit returns 3 rows", rows.length === 3, `n=${rows.length}`);
  if (rows.length === 3) {
    // NOTE (live finding 2026-12-07): a quote CAN return outUsd slightly ABOVE
    // inUsd — Jupiter's routed execution price can beat the CoinGecko spot
    // price used to size the trade (stale/lagging spot). That is a negative
    // execution shortfall (a price improvement), not an error. So assert sane
    // bounds, not out<gross.
    check("exit proceeds sane (0 < out <= 105% of gross)", rows.every((r) => r.outUsd > 0 && r.outUsd <= r.sizeUsd * 1.05),
      rows.map((r) => `${r.sizeUsd}->${r.outUsd.toFixed(2)}`).join(", "));
    const shortfalls = rows.map((r) => r.executionShortfallPct);
    check("exit execution shortfall monotonic increasing ($50k > $10k > $1k shortfall)", shortfalls[0] < shortfalls[1] && shortfalls[1] < shortfalls[2],
      `shortfalls=${shortfalls.map((s) => s.toFixed(2)).join(", ")}`);
    // Fee is informational only: outUsd is used as-is (never outUsd minus fee).
    // Recomputing the shortfall from size/out must reproduce the reported value.
    check("exit shortfall recomputes from size/out (fee never subtracted)", rows.every((r) =>
      Math.abs(r.executionShortfallPct - ((r.sizeUsd - r.outUsd) / r.sizeUsd) * 100) < 1e-6),
      rows.map((r) => `${r.sizeUsd}: fee $${r.feeUsd.toFixed(2)} informational`).join(", "));
    check("exit feeBps = 10 for STONK", rows.every((r) => r.feeBps === 10), `feeBps=${rows.map((r) => r.feeBps).join(",")}`);
    check("exit router present", rows.every((r) => typeof r.router === "string" && r.router.length > 0), rows.map((r) => r.router).join(","));
    check("exit jupiter priceImpactPct shown (even if ~0)", rows.every((r) => r.jupiterPriceImpactPct !== undefined));
    check("exit poolOnly model present", rows.every((r) => r.poolOnly && r.poolOnly.outUsd > 0));
    check("exit rows carry reference price + fee fields", rows.every((r) =>
      r.referencePriceUsd > 0 && typeof r.platformFeeBps !== "undefined" &&
      (r.outAmountField === "totalOutputAmount" || r.outAmountField === "outAmount")),
      rows.map((r) => r.outAmountField).join(","));
    const ladder = e.json?.data?.ladder || [];
    check("exit ladder has 1/2/5/10% entries", ladder.length === 4 &&
      [1, 2, 5, 10].every((t, i) => ladder[i]?.thresholdPct === t),
      ladder.map((l) => `≤${l.thresholdPct}%:${l.kind}`).join(", "));
    check("exit ladder kinds are in the allowed set", ladder.every((l) =>
      ["verified", "observed", "capped", "below-minimum", "none"].includes(l.kind)),
      ladder.map((l) => l.kind).join(","));
    check("exit ladder capped entries have sizeUsd == maxTestedUsd", ladder
      .filter((l) => l.kind === "capped")
      .every((l) => l.sizeUsd === l.maxTestedUsd && l.sizeUsd === e.json.data.maxTestedUsd),
      ladder.filter((l) => l.kind === "capped").map((l) => `≤${l.thresholdPct}%: $${l.sizeUsd}`).join(", ") || "no capped entries");
    check("exit probes present with maxTestedUsd", Array.isArray(e.json?.data?.probes) &&
      e.json.data.probes.length > 0 && typeof e.json.data.maxTestedUsd === "number" && e.json.data.maxTestedUsd > 0,
      `probes=${e.json?.data?.probes?.length} maxTested=$${e.json?.data?.maxTestedUsd}`);
  }
  check("exit source+timestamp present", Boolean(e.json?.source && e.json?.fetchedAt));
  check("exit response contains no API key", KEY ? !e.text.includes(KEY) : true);

  // --- custom size (ladder disabled: one quote, no full ladder) ---
  const c = await getJson(`/api/exit?mint=${STONK}&sizes=25000&ladder=0`);
  check("exit custom size $25000 returns 1 row", c.json?.data?.rows?.length === 1 && c.json.data.rows[0].outUsd > 0,
    `out=${c.json?.data?.rows?.[0]?.outUsd}`);
  check("exit custom size disables ladder probes", (c.json?.data?.ladder || []).every((l) => l.kind === "none") &&
    (c.json?.data?.probes || []).length === 1,
    `probes=${c.json?.data?.probes?.length} ladder=${(c.json?.data?.ladder || []).map((l) => l.kind).join(",")}`);

  // --- /api/embed ---
  const em = await getJson(`/api/embed?mint=${STONK}`);
  check("embed JSON status 200", em.status === 200, `HTTP ${em.status}`);
  check("embed has 3 exit rows", (em.json?.data?.exit || []).length === 3);
  check("embed response contains no API key", KEY ? !em.text.includes(KEY) : true);

  // --- error handling: invalid mint ---
  const bad = await getJson(`/api/analyze?mint=not-a-mint`);
  check("analyze invalid mint -> 400 with error JSON", bad.status === 400 && Boolean(bad.json?.error), `HTTP ${bad.status}`);
  // 44 base58 characters can decode to 33 bytes; it must be rejected by length-of-bytes, not just regex.
  const bad44 = await getJson(`/api/analyze?mint=${"z".repeat(44)}`);
  check("analyze 44-char 33-byte mint -> 400", bad44.status === 400 && Boolean(bad44.json?.error), `HTTP ${bad44.status}`);
} catch (err) {
  check("integration harness ran without exception", false, String(err));
}

console.log(`\nINTEGRATION: ${pass} passed, ${fail} failed, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(fail > 0 ? 1 : 0);
