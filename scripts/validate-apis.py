#!/usr/bin/env python3
"""Live validation: CoinGecko Analyst, Jupiter Swap v2, Solana RPC. Key never printed."""
import json, os, sys, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
env = {}
for line in (ROOT / ".env.local").read_text().splitlines():
    if "=" in line and not line.strip().startswith("#"):
        k, v = line.split("=", 1)
        env[k.strip()] = v.strip()
CG = env.get("COINGECKO_API_KEY", "")
RPC = env.get("SOLANA_RPC_URL", "https://api.mainnet-beta.solana.com")
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
# Candidates: BONK, JUP, RAY
TOKENS = {
    "BONK": ("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 5),
    "JUP": ("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", 6),
    "RAY": ("4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6", 6),
}
def get(url, headers=None, timeout=20):
    req = urllib.request.Request(url, headers=headers or {})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = r.read().decode()
        return r.status, json.loads(body), round((time.time()-t0)*1000)
def post(url, payload, timeout=20):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, json.loads(r.read().decode()), round((time.time()-t0)*1000)

out = {"validated_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "coingecko": {}, "jupiter": {}, "solana": {}, "tokens": {}}
# 1 CoinGecko ping + key status (do not print key; only length + prefix type)
out["coingecko"]["key_present"] = bool(CG)
out["coingecko"]["key_length"] = len(CG)
try:
    s, b, ms = get("https://pro-api.coingecko.com/api/v3/ping", {"x-cg-pro-api-key": CG})
    out["coingecko"]["ping"] = {"status": s, "ms": ms, "body": b}
except Exception as e:
    out["coingecko"]["ping"] = {"error": str(e)}
# 2 Token info via CoinGecko onchain for each candidate
for sym, (mint, dec) in TOKENS.items():
    try:
        s, b, ms = get(f"https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/{mint}/info", {"x-cg-pro-api-key": CG})
        d = b.get("data", {})
        a = d.get("attributes", {})
        out["tokens"][sym] = {"mint": mint, "decimals": dec, "status": s, "ms": ms,
            "name": a.get("name"), "symbol": a.get("symbol"),
            "price_usd": a.get("price_usd"), "fdv_usd": a.get("fdv_usd"),
            "total_supply": a.get("total_supply"), "decimals_from_api": a.get("decimals"),
            "pools_top": []}
        # pools
        try:
            s2, b2, ms2 = get(f"https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/{mint}/pools?page=1", {"x-cg-pro-api-key": CG})
            for p in (b2.get("data") or [])[:3]:
                pa = p.get("attributes", {})
                out["tokens"][sym]["pools_top"].append({"address": p.get("id"), "name": pa.get("name"), "dex": pa.get("dex_id"), "reserve_usd": pa.get("reserve_in_usd"), "pool_created_at": pa.get("pool_created_at")})
        except Exception as e:
            out["tokens"][sym]["pools_error"] = str(e)
    except Exception as e:
        out["tokens"][sym] = {"error": str(e)}
# 3 Jupiter v2 order quotes: sell token -> USDC, sizes $1000/$10000/$50000 (approx via price)
for sym, (mint, dec) in TOKENS.items():
    price = None
    try:
        price = float(out["tokens"][sym].get("price_usd") or 0)
    except Exception:
        price = 0
    out["jupiter"][sym] = {}
    if price and price > 0:
        for usd in (1000, 10000, 50000):
            amount_atomic = int(usd / price * (10 ** dec))
            try:
                s, b, ms = get(f"https://api.jup.ag/swap/v2/order?inputMint={mint}&outputMint={USDC}&amount={amount_atomic}&slippageBps=50")
                out_amt = int(b.get("outAmount") or 0)
                # USDC 6 decimals
                out_usd = out_amt / 1e6
                impact = (out_usd - usd) / usd * 100 if usd else None
                out["jupiter"][sym][f"${usd}"] = {"status": s, "ms": ms, "in_amount_atomic": amount_atomic,
                    "out_amount_usdc": out_usd, "price_impact_pct": b.get("priceImpactPct"),
                    "computed_impact_pct": round(impact, 4) if impact is not None else None,
                    "fee_bps": b.get("feeBps"), "router": b.get("router"),
                    "swap_usd": b.get("swapUsd"), "slippage_bps": b.get("slippageBps")}
            except Exception as e:
                out["jupiter"][sym][f"${usd}"] = {"error": str(e)}
# 4 Solana RPC: getTokenSupply for BONK + getSlot
try:
    s, b, ms = post(RPC, {"jsonrpc": "2.0", "id": 1, "method": "getTokenSupply", "params": [TOKENS["BONK"][0]]})
    out["solana"]["getTokenSupply_BONK"] = {"status": s, "ms": ms, "result": b.get("result")}
except Exception as e:
    out["solana"]["getTokenSupply_BONK"] = {"error": str(e)}
try:
    s, b, ms = post(RPC, {"jsonrpc": "2.0", "id": 2, "method": "getSlot"})
    out["solana"]["getSlot"] = {"status": s, "ms": ms, "result": b.get("result")}
except Exception as e:
    out["solana"]["getSlot"] = {"error": str(e)}

dest = ROOT / "validation-live.json"
dest.write_text(json.dumps(out, indent=2))
print(json.dumps(out, indent=2)[:12000])
print("WROTE", dest)
