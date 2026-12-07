#!/usr/bin/env bash
# Acceptance: production build + prod server + HTTP checks + live numbers.
# Writes test-results.md. Never prints the API key.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
PORT="${PORT:-3100}"
BASE="http://localhost:$PORT"
STONK="6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx"
RESULTS="$ROOT/test-results.md"
PASS=0; FAIL=0
declare -a LINES

note() { LINES+=("$1"); echo "$1"; }
check() { # check <name> <ok:0|1> <detail>
  if [ "$2" = "0" ]; then PASS=$((PASS+1)); note "- PASS: $1 $3"; else FAIL=$((FAIL+1)); note "- FAIL: $1 $3"; fi
}
http_code() { curl -s -o /tmp/exit-acc-body.txt -w "%{http_code}" --max-time 60 "$1"; }

note "# ExitReality — acceptance run"
note ""
note "Run at: $(date -u +%Y-%m-%dT%H:%M:%SZ) (UTC)"
note ""

# 1. Unit tests
if npm test > /tmp/exit-acc-unit.log 2>&1; then
  UNIT_SUMMARY=$(grep -E "pass|fail" /tmp/exit-acc-unit.log | tail -3 | tr '\n' ' ')
  check "unit tests (node --test)" 0 "($UNIT_SUMMARY)"
else
  check "unit tests (node --test)" 1 "(see /tmp/exit-acc-unit.log)"
fi

# 2. Production build
if npm run build > /tmp/exit-acc-build.log 2>&1; then
  check "production build (npm run build)" 0 ""
else
  check "production build (npm run build)" 1 "(see /tmp/exit-acc-build.log)"
  note ""
  note "## Summary"
  note ""
  note "- Unit/integration/acceptance: see above. Build failed — server checks skipped."
  printf "%s\n" "${LINES[@]}" > "$RESULTS"
  echo "WROTE $RESULTS"
  exit 1
fi

# 3. Start prod server
(npm run start -- -p "$PORT" > /tmp/exit-acc-server.log 2>&1 & echo $! > /tmp/exit-acc-server.pid)
sleep 5
for i in $(seq 1 12); do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 5 "$BASE/api/analyze?mint=$STONK" || true)
  [ "$code" = "200" ] && break
  sleep 5
done

# 4. Page + API checks
for path in "/" "/report?mint=$STONK" "/embed?mint=$STONK"; do
  code=$(http_code "$BASE$path")
  if [ "$code" = "200" ]; then check "GET $path -> 200" 0 ""; else check "GET $path -> 200" 1 "(got $code)"; fi
done
code=$(http_code "$BASE/api/analyze?mint=$STONK")
if [ "$code" = "200" ]; then check "GET /api/analyze STONK -> 200" 0 ""; else check "GET /api/analyze STONK -> 200" 1 "(got $code)"; fi
code=$(http_code "$BASE/api/exit?mint=$STONK&sizes=1000,10000,50000")
if [ "$code" = "200" ]; then check "GET /api/exit STONK -> 200" 0 ""; else check "GET /api/exit STONK -> 200" 1 "(got $code)"; fi
code=$(http_code "$BASE/api/embed?mint=$STONK")
if [ "$code" = "200" ]; then check "GET /api/embed STONK -> 200" 0 ""; else check "GET /api/embed STONK -> 200" 1 "(got $code)"; fi

# 5. Live numbers (from the prod server, parsed with node — no key involved)
node -e "
const fs=require('fs');
const exit=JSON.parse(fs.readFileSync('/tmp/exit-acc-body.txt','utf8'));
" 2>/dev/null || true
curl -s --max-time 60 "$BASE/api/exit?mint=$STONK&sizes=1000,10000,50000" > /tmp/exit-acc-exit.json
curl -s --max-time 60 "$BASE/api/analyze?mint=$STONK" > /tmp/exit-acc-analyze.json
node <<'NODE' >> /tmp/exit-acc-live.md
const fs=require('fs');
try {
  const a=JSON.parse(fs.readFileSync('/tmp/exit-acc-analyze.json','utf8')).data;
  const e=JSON.parse(fs.readFileSync('/tmp/exit-acc-exit.json','utf8')).data;
  console.log('## Live numbers (STONK, from the production server)');
  console.log('');
  console.log('- Fetched at: ' + (e.fetchedAt||a.fetchedAt));
  console.log('- Price: $' + Number(a.token.priceUsd).toFixed(6) + ' · FDV: $' + Number(a.token.fdvUsd).toLocaleString() + ' · 24h volume: $' + Number(a.token.volume24hUsd).toLocaleString());
  console.log('- Decimals: ' + a.decimals + ' (CoinGecko ' + a.decimalsSources.coingecko + ' = Solana RPC ' + a.decimalsSources.solanaRpc + ')');
  console.log('- Top pool: ' + (a.topPool?a.topPool.name:'—') + ' · reserve $' + Number(a.topPool?a.topPool.reserveUsd:0).toLocaleString() + ' · locked liquidity ' + (a.topPool?a.topPool.lockedLiquidityPct:'—') + '%');
  console.log('- Holders endpoint: ' + (a.holdersPlan === 'demo' ? 'Demo — top_holders requires Analyst+; RPC fallback used' : a.holdersAvailable ? 'Analyst+ plan — top_holders supported (actual source in concentration)' : 'unavailable — no fabricated holder list'));
  for (const r of e.rows) {
    console.log('- Sell $' + r.sizeUsd.toLocaleString() + ' -> receive $' + r.outUsd.toFixed(2) + ' (' + r.executionShortfallPct.toFixed(2) + '% estimated execution shortfall, fee ' + r.feeBps + ' bps informational, router ' + r.router + ')');
  }
  console.log('- Exit ladder: ' + e.ladder.map(l=> '≤'+l.thresholdPct+'% → '+(l.kind==='capped' ? 'at least $'+Math.round(l.sizeUsd).toLocaleString()+' (capped)' : l.sizeUsd!=null ? '$'+Math.round(l.sizeUsd).toLocaleString()+' ('+l.kind+')' : '— ('+l.kind+')')).join(' · '));
} catch(err){ console.log('## Live numbers\n\n- FAILED to parse API responses: '+err.message); }
NODE

# 6. Integration suite against the prod server
if BASE="$BASE" node scripts/test-integration.mjs > /tmp/exit-acc-int.log 2>&1; then
  check "integration suite vs prod server" 0 "($(tail -1 /tmp/exit-acc-int.log))"
else
  check "integration suite vs prod server" 1 "($(tail -1 /tmp/exit-acc-int.log))"
fi

# 7. Stop server
kill "$(cat /tmp/exit-acc-server.pid)" 2>/dev/null || true

note ""
note "## Summary"
note ""
note "- Acceptance: $PASS passed, $FAIL failed."
note "- Unit-test log: /tmp/exit-acc-unit.log · Build log: /tmp/exit-acc-build.log · Integration log: /tmp/exit-acc-int.log"
note "- Screenshot: see test-results.md addendum (captured separately if a headless browser was available)."

printf "%s\n" "${LINES[@]}" > "$RESULTS"
cat /tmp/exit-acc-live.md >> "$RESULTS"
echo ""
echo "WROTE $RESULTS"
[ "$FAIL" -gt 0 ] && exit 1 || exit 0
