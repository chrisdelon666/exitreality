// P1 live verification vs a running server (default http://localhost:3100).
// Usage: BASE=http://localhost:3101 node scripts/verify-p1.mjs
// Prints PASS/FAIL per check and "P1-VERIFY: X passed, Y failed".
// Exit code non-zero on any failure. Never prints the CoinGecko key.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const BASE = process.env.BASE || "http://localhost:3100";
const STONK = "6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx";
const UNKNOWN_MINT = "11111111111111111111111111111111"; // valid base58, not a token mint
const SYSTEM_PROGRAM = "11111111111111111111111111111111"; // valid address, zero holdings

// Read the key only to assert it never appears in a response body; never log it.
let cgKey = "";
try {
  const envPath = join(dirname(fileURLToPath(import.meta.url)), "..", ".env.local");
  if (existsSync(envPath)) {
    const m = readFileSync(envPath, "utf8").match(/COINGECKO_API_KEY\s*=\s*(\S+)/);
    if (m) cgKey = m[1];
  }
} catch { /* ignore */ }
if (!cgKey && process.env.COINGECKO_API_KEY) cgKey = process.env.COINGECKO_API_KEY;

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
function noKey(body) {
  if (!cgKey) return true; // nothing to check against; key not available locally
  return !body.includes(cgKey);
}
async function get(path, timeoutMs = 180000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, { signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON (md) */ }
    return { status: res.status, text, json };
  } finally {
    clearTimeout(t);
  }
}

const started = Date.now();

// 1. /api/compare default
try {
  const r = await get("/api/compare");
  const d = r.json?.data;
  const ok =
    r.status === 200 &&
    Array.isArray(d?.tokens) && d.tokens.length === 3 &&
    Array.isArray(d?.cheapestBySize) && d.cheapestBySize.length > 0 &&
    d.tokens.every((t) => Array.isArray(t.rows) && t.rows.every((row) => typeof row.executionShortfallPct === "number")) &&
    noKey(r.text);
  check("compare default: 3 tokens, cheapestBySize, rows carry executionShortfallPct, no key in body", ok,
    `status=${r.status} tokens=${d?.tokens?.length ?? "?"} cheapest=${d?.cheapestBySize?.length ?? "?"}`);
} catch (e) { check("compare default", false, String(e)); }

// 2. /api/compare with unknown-but-valid mint -> in failed, not fabricated
try {
  const r = await get(`/api/compare?mints=${STONK},${UNKNOWN_MINT}`);
  const d = r.json?.data;
  const ok =
    r.status === 200 &&
    Array.isArray(d?.failed) && d.failed.some((f) => f.mint === UNKNOWN_MINT) &&
    !d.tokens.some((t) => t.mint === UNKNOWN_MINT);
  check("compare unknown mint appears in failed, no fabricated row", ok,
    `status=${r.status} failed=${JSON.stringify(d?.failed?.map((f) => f.mint.slice(0, 6)) ?? [])}`);
} catch (e) { check("compare unknown mint", false, String(e)); }

// 3. /api/wallet system program address: 200, no fabricated values, and the
// RPC scan/pricing bounds are disclosed. The address is a program account with
// thousands of dust token accounts and some real USDC; the old "dust-only"
// assumption is no longer valid.
try {
  const r = await get(`/api/wallet?address=${SYSTEM_PROGRAM}`);
  const d = r.json?.data;
  const ok =
    r.status === 200 && !r.json?.error &&
    Array.isArray(d?.holdings) &&
    typeof d?.totals?.totalValueUsd === "number" &&
    d?.coverage?.nativeSolIncluded === false &&
    (d?.coverage?.scanTruncated === true || d?.coverage?.pricingOmittedCount > 0) &&
    d?.complete === false;
  check("wallet system-program address: 200, explicit scan/pricing caps, no fabricated completeness", ok,
    `status=${r.status} holdings=${d?.holdings?.length ?? "?"} totalValue=${d?.totals?.totalValueUsd ?? "?"} scanTruncated=${d?.coverage?.scanTruncated ?? "?"} omitted=${d?.coverage?.pricingOmittedCount ?? "?"}`);
} catch (e) { check("wallet system-program coverage", false, String(e)); }

// 4. /api/wallet invalid address -> 400
try {
  const r = await get("/api/wallet?address=not-an-address");
  check("wallet invalid address -> 400", r.status === 400, `status=${r.status}`);
} catch (e) { check("wallet invalid address", false, String(e)); }

// 5. /api/concentration STONK
try {
  const r = await get(`/api/concentration?mint=${STONK}`);
  const d = r.json?.data;
  const ok =
    r.status === 200 &&
    typeof d?.top10SharePct === "number" && d.top10SharePct >= 0 && d.top10SharePct <= 100 &&
    typeof d?.note === "string" && d.note.includes("not owners");
  check("concentration STONK: top10SharePct 0..100, note contains 'not owners'", ok,
    `status=${r.status} top10=${d?.top10SharePct ?? "?"}`);
} catch (e) { check("concentration STONK", false, String(e)); }

// 6. /api/brief?mint=STONK&format=md
try {
  const r = await get(`/api/brief?mint=${STONK}&format=md`);
  const ok =
    r.status === 200 &&
    r.text.toLowerCase().includes("methodology") &&
    (r.text.includes("https://pro-api.coingecko.com/api/v3") ||
      r.text.includes("https://api.jup.ag/swap/v2") ||
      r.text.includes("https://api.mainnet-beta.solana.com")) &&
    noKey(r.text);
  check("brief format=md: 200, contains methodology + source URL, no key", ok, `status=${r.status} len=${r.text.length}`);
} catch (e) { check("brief format=md", false, String(e)); }

// 7. /api/compare invalid mint -> 400
try {
  const r = await get("/api/compare?mints=not-a-mint");
  check("compare invalid mint -> 400", r.status === 400, `status=${r.status}`);
} catch (e) { check("compare invalid mint", false, String(e)); }

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`P1-VERIFY: ${passed} passed, ${failed} failed (${((Date.now() - started) / 1000).toFixed(1)}s)`);
process.exit(failed > 0 ? 1 : 0);
