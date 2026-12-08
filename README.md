# ExitReality

**What can you actually exit for?** Exit-liquidity forensics for Solana tokens.

ExitReality answers one question with live data: if you sell $1,000 / $10,000 / $50,000 of a Solana token right now, what do you actually receive — after routing, fees, and price impact?

Built for the **CoinGecko × Superteam Long Tail hackathon** (Analytics, Data & Media track).

- **Live Production App:** https://exitreality.vercel.app/
- **Public Repository:** https://github.com/chrisdelon666/exitreality
- **Demo Video (2:19):** https://youtu.be/YHreD38IuxU

## Preview & Live Production Screenshots (v2.2)

![ExitReality v2.2 Live Demo Preview](docs/media/exitreality-demo-preview.gif)

| CoinGecko Discovery, RWAs & Exit Reality Intelligence (`/`) | Interactive Exit Liquidity Curve & Unified Stress Slider |
|---|---|
| ![Dashboard Hero](docs/media/01-dashboard-hero.png) | ![Exit Curve and Stress Slider](docs/media/02-exit-curve-ladder.png) |

| Cross-Token Comparison (`$SPYx / $NVDAx / $TSLAx` xStocks) | Multi-Pool Venue HHI Fragility & 7-Day (`168h`) OHLCV |
|---|---|
| ![Cross-Token Comparison](docs/media/03-cross-token-comparison.png) | ![Multi-Pool Fragility and 7d OHLCV](docs/media/04-multi-pool-fragility.png) |

| Clean Sorted Read-Only Wallet Forensics | Live CoinGecko Analyst Whale Exit Stress & 7d Holder Growth |
|---|---|
| ![Sorted Wallet Forensics](docs/media/05-wallet-exit-analysis.png) | ![CoinGecko Analyst Whale Stress and Top Holders](docs/media/06-analyst-top-holders.png) |

| Sanitized CoinGecko Top Traders (Outlier & Transfer-In Guards) | 1-Click `1200×630` PNG Share Card Exporter |
|---|---|
| ![Sanitized CoinGecko Top Traders](docs/media/07-sanitized-top-traders.png) | ![1200x630 PNG Share Card](docs/media/08-sharecard-stonk.png) |

## Live demo (local)

```bash
npm install
cp .env.example .env.local   # set COINGECKO_API_KEY and COINGECKO_API_PLAN (demo or pro)
npm run dev                  # http://localhost:3000
```

Use Node 22 / npm 10 (`.nvmrc` is included). Node 18.16 with npm 9 can
install `@tailwindcss/oxide` without its native binding and fail the build.

Production check:

```bash
npm run build
npm run start                # http://localhost:3000
```

Tests:

```bash
npm test                     # unit + regression tests (node --test)
BASE=http://localhost:3000 node scripts/test-integration.mjs
BASE=http://localhost:3000 node scripts/verify-p1.mjs   # P1 live checks (compare/wallet/concentration/brief)
bash scripts/test-acceptance.sh   # build + prod server + HTTP checks, writes test-results.md
```

## What it does

- **Fast Progressive Load & Live CoinGecko Discovery (`/api/discover`)**: decoupled CoinGecko + Solana RPC fetch renders the Hero diagnosis, KPIs, 7d OHLCV, and trades in ~2s while Jupiter quotes stream in; compact tabbed selector switches between **Core** (`STONK / BONK / JUP`), **Solana xStocks RWAs** (`$SPYx / $NVDAx / $TSLAx / $AAPLx`), and **Live Trending Solana** (`/onchain/networks/solana/trending_pools`) plus live ticker/name/mint search (`/onchain/search/pools`).
- **Exit Reality Intelligence Hero Diagnosis (`lib/fragility.ts`)**: instant **Paper-to-Exit Multiple** (`FDV ÷ ≤5% exit capacity`, preserving `≤ Nx` / `≥ X%` bounds whenever capped), **Multi-Pool Tracked Depth & Venue HHI** across up to 20 CoinGecko pools, **Routing Advantage / Routed Shortfall** vs. single-pool `x·y=k` model, and **Unlocked Top-Pool Exposure / Top-Pool Locked Share** alongside single-RPC SPL / Token-2022 mint & freeze authority + extension inspection (`transferFeeConfig`, `permanentDelegate`).
- **Interactive SVG Exit Liquidity Curve & Unified Stress Slider**: plots live Jupiter v2 probe quotes (`$250` → `$200,000`) on a routed-anchored Y-axis against a clipped single-pool `x·y=k` curve (with explicit overflow disclosure), hover tooltips, log-space stress slider, exact USD input, inline `LIVE QUOTE` verification, and per-size fault isolation so thin-LP trending pools disclose unquotable sizes cleanly instead of crashing.
- **Multi-Pool Venue Fragility & 7-Day (`168h`) OHLCV Regime Chart**: stacked DEX reserve distribution bar, top-6 pool breakdown table, `24h Vol/LP` turnover ratio, and toggleable `24h / 7d` price area + volume histogram with realized daily volatility (`σ`) and 7-day drawdown.
- **Whale Exit Stress Test, 7d Holder Growth & Sanitized Top Traders (`lib/concentration.ts`)**: combines CoinGecko Analyst `top_holders` (up to 20 wallets with USD values & `LP` labels), `holders_chart` (7-day holder count trajectory), `tokens/{mint}/info` (GT Score & 4-tier supply distribution), and `top_traders` (Beta — with spot-price outlier masking and `$0`-buy `transfer-in` badges) to compute `#1 non-LP-labeled address ÷ ≤5% Jupiter exit capacity` with 1-click **`Inspect whale wallet →`** forensics. Automatic graceful fallback to Solana RPC `getTokenLargestAccounts` on Demo keys.
- **1-Click `1200×630` Shareable PNG Card, 3-Post X Thread & Social Open Graph**: pure client-side Canvas exporter rendering an X/Substack-ready graphic, 1-click **3-post forensic X thread copy**, static `app/opengraph-image.png`, synced `/report` & `/embed` (`?lite=1` quota-safe), and 8-section Markdown research brief (`/api/brief?format=md`).
- **Dashboard `/`** (default token STONK, tabbed Core / xStocks RWAs / Trending + live search): live price, FDV, 24h volume, top-pool reserve, locked-liquidity %, pool age, 24h buy/sell balance, recent trades (with Solscan links), and 1-click sample Solana wallet preset.
- **Exit simulation**: Jupiter Swap API v2 quote-only simulation for $1,000 / $10,000 / $50,000 — tokens sold, net proceeds, estimated execution shortfall, platform fee, effective price, Jupiter's own `priceImpactPct`, and a single-pool x·y=k model estimate for contrast (with explicit disclosure rows for any size that exceeds available pool liquidity).
- **Exit ladder**: max single sell that keeps estimated execution shortfall ≤ 1% / ≤ 2% / ≤ 5% / ≤ 10%, from bounded live probe quotes (grid $250 / $1k / $5k / $25k / $100k, + $200k only if $100k still fits 10%) with one verification quote per bracketed threshold. Capped entries are reported as “at least” the largest tested size.
- **Dynamic mint input**: any Solana mint address (base58-validated) can be loaded; unknown/untradeable mints fail with a clear message.
- **Auto-run cross-token comparison**: `/api/compare` + dashboard section — 1-click xStocks RWA (`SPYx / NVDAx / TSLAx`) or `STONK / BONK / JUP` (or any 2–5 mints) at identical USD sizes, cheapest token per size, shortfall curves, and insights computed from live numbers.
- **Clean public wallet exit analysis**: read-only wallet address → SPL holdings (classic + Token-2022) via Solana RPC `getTokenAccountsByOwner`, covered by a bounded multi-mint scan and CoinGecko `tokens/multi` batch pricing; up to 10 market holdings quoted in full, sorted with quoted holdings & USDC first and unpriced/dust holdings collapsed behind a transparent expand toggle. Existing USDC is counted at nominal value and never quoted; every unpriced/omitted/rate-limited/no-route/decimals-conflict holding is disclosed separately. No signing, no connection.
- **Holder concentration**: prefers CoinGecko `top_holders` (Analyst+; wallet addresses/labels), falls back to Solana RPC `getTokenLargestAccounts` raw token-account shares. Neither is presented as verified beneficial ownership or an upper bound.
- **Research brief**: `/api/brief` (JSON or `?format=md`) + download button — comparison, wallet, and concentration findings as Markdown with numbers, sources, timestamps, methodology, and limitations, including “Data by CoinGecko API”.
- **Liquidity forensics**: pool age, reserve, volume, buy/sell imbalance, locked-liquidity flag, recent trades.
- **Shareable report `/report?mint=…`**: printable with explicit timezone timestamps, copy-report-link, copy-summary-for-X, comparison + concentration summaries, and research-brief download.
- **Embeddable card `/embed?mint=…`**: standalone minimal card (no nav) + copyable responsive `<iframe>` snippet on the dashboard; JSON at `/api/embed?mint=…`. The card shows the ladder with verified/capped kinds, the top-10 concentration share, and a linked “Data by CoinGecko API” attribution.

## Architecture

```
app/page.tsx            Dashboard (client, fetches /api/*)
app/report/page.tsx     Shareable printable report
app/embed/page.tsx      Embeddable card (standalone)
app/api/analyze/route.ts  CoinGecko token + pools + pool detail + trades + OHLCV + RPC decimals
app/api/exit/route.ts     Jupiter v2 quotes for N sizes + exit ladder
app/api/compare/route.ts  Cross-token comparison (2–5 mints, same USD sizes)
app/api/wallet/route.ts   Read-only wallet exit analysis
app/api/concentration/route.ts  Holder concentration via Solana RPC
app/api/brief/route.ts    Research brief (JSON or Markdown)
app/api/embed/route.ts    Compact JSON for the embed card
lib/coingecko.ts        CoinGecko Onchain API client (server only; Demo/Pro, batch tokens, top_holders)
lib/jupiter.ts          Jupiter Swap API v2 client (quote-only; queue, key, retries)
lib/solana.ts           Public Solana RPC: getTokenSupply, getTokenLargestAccounts, getTokenAccountsByOwner
lib/analyze.ts          Shared server-side analysis
lib/exit.ts             Exit simulation + ladder
lib/compare.ts          Cross-token comparison
lib/wallet.ts           Wallet holdings, batch pricing, USDC nominal accounting
lib/concentration.ts    Holder concentration (top_holders preferred, RPC fallback)
lib/brief.ts            Research-brief Markdown builder (pure)
lib/math.ts             Pure math + format helpers (unit-tested)
lib/cache.ts            60s in-memory TTL cache (complete results only)
tests/math.test.ts      Pure math and formatting tests
tests/regression.test.ts  Regression tests (stale, price improvement, missing data, no-route, 429, decimals)
tests/resolve-ts-hooks.mjs  Test-only TS import hook (app code untouched)
scripts/validate-live-v2.mjs   Live validation of all three APIs
scripts/test-integration.mjs    Integration tests vs a running server
scripts/verify-p1.mjs   Live P1 checks (compare/wallet/concentration/brief)
scripts/test-acceptance.sh      Build + prod server + HTTP checks
```

## How CoinGecko API is used

CoinGecko's Onchain API is the core market-data backbone across **12 live CoinGecko Onchain endpoints** (9 Demo-compatible endpoints + 3 live Analyst/Pro analytics endpoints, all with automatic graceful Demo/RPC fallback):
- `GET /onchain/networks/solana/trending_pools` — live trending Solana long-tail discovery strip (`/api/discover`).
- `GET /onchain/search/pools` — live Solana token/pool lookup by ticker, name, or address (`/api/discover?q=...`).
- `GET /onchain/networks/solana/tokens/{mint}` and `…/tokens/{mint}/info` — live spot reference price, FDV, market cap, 24h volume, decimals cross-checked against Solana RPC, CoinGecko GT Score, total holder count, and 4-tier supply distribution (`top_10 / 11–20 / 21–40 / rest`).
- `GET /onchain/networks/solana/tokens/multi/{addresses}` — batched multi-mint pricing/metadata for read-only Solana wallet scans (up to 100 mints in chunked requests; 30/batch on Demo, 50/batch on Analyst/Pro).
- `GET /onchain/networks/solana/tokens/{mint}/pools` and `/onchain/networks/solana/pools/{pool}` — full multi-pool liquidity depth (up to 20 pools across Orca, Meteora, Raydium CLMM, PumpSwap, etc.) driving venue HHI concentration, unlocked top-pool pull stress exposure, `24h Vol/LP` turnover, DEX relationship extraction, pool age, buy/sell imbalance, and `locked_liquidity_percentage` risk flagging.
- `GET /onchain/networks/solana/pools/{pool}/trades` and `/ohlcv/hour?limit=168` — live recent swaps and 7-day (168h) price + volume candles powering realized volatility and drawdown regime metrics.
- `GET /onchain/networks/solana/tokens/{mint}/top_holders` — live Analyst/Pro holder concentration returning top Solana wallet addresses with labels (`LP`) and USD values (`COINGECKO_API_PLAN=pro`), powering the Whale Exit Stress Test with automatic fallback to Solana RPC `getTokenLargestAccounts` on Demo keys.
- `GET /onchain/networks/solana/tokens/{mint}/holders_chart?days=7` — 7-day holder count growth sparkline & percentage delta (Analyst+; omitted gracefully on Demo).
- `GET /onchain/networks/solana/tokens/{mint}/top_traders?traders=10` — top wallet traders by realized PnL and buy/sell volume (Analyst+ Beta; applies spot-price outlier masking and `$0`-buy transfer-in badges for quant integrity).
- All CoinGecko API calls run strictly server-side inside Next.js Route Handlers with complete-only TTL caching (`?lite=1` on `/embed` and `/report` to avoid redundant enrichment calls), and linked **“Data by CoinGecko API”** attribution is shown on `/`, `/report`, `/embed`, exported Markdown research briefs, and exported `1200×630` PNG share cards.

## How Solana is used

- **Direct Solana JSON-RPC (`lib/solana.ts` via `SOLANA_RPC_URL`):** `getAccountInfo(jsonParsed)` reads token decimals plus SPL / Token-2022 mint & freeze authorities and extensions (`transferFeeConfig`, `permanentDelegate`) in a single call (with `getTokenSupply` fallback), cross-checking decimals against CoinGecko and blocking trade sizing on conflict; `getTokenAccountsByOwner` scans classic SPL and Token-2022 balances for read-only public wallet exit analysis; `getTokenLargestAccounts` provides the verified concentration fallback. (`@solana/web3.js` is included as a standalone verification utility in `scripts/verify-solana-web3.mjs`.)
- **Jupiter Swap API v2 (`GET /swap/v2/order`, quote-only without `taker`):** Live routed Solana DEX quotes (`transaction: null`, zero custody, zero wallet connection, zero signing) settled in 6-decimal Solana USDC across Orca, Meteora, Raydium, OKX, PumpSwap, and Metis/JupiterZ.
- **Solscan deep links:** Direct explorer links for recent top-pool trades and largest token accounts/holders.

## APIs used (all live, no mock data)

| Source | Endpoints |
|---|---|
| CoinGecko Onchain API (Analyst/Pro or Demo) | `/tokens/{mint}`, `…/tokens/{mint}/info`, `…/tokens/multi/{addresses}`, `…/tokens/{mint}/pools`, `/pools/{pool}`, `…/pools/{pool}/trades`, `…/pools/{pool}/ohlcv/hour` (168h/7d), `…/trending_pools`, `/onchain/search/pools`, plus Analyst+ `…/top_holders`, `…/holders_chart?days=7`, and `…/top_traders` (Beta) |
| Jupiter Swap API v2 | `GET /swap/v2/order` **without `taker`** (quote-only, `transaction: null`); optional `x-api-key` |
| Solana JSON-RPC (public or provider) | `getAccountInfo(jsonParsed)` (decimals + SPL / Token-2022 authorities & extensions; `getTokenSupply` fallback), `getTokenLargestAccounts` (concentration fallback), `getTokenAccountsByOwner` (wallet holdings, classic + Token-2022) |

Base URLs: Demo `https://api.coingecko.com/api/v3` with `x-cg-demo-api-key`; Pro/Analyst `https://pro-api.coingecko.com/api/v3` with `x-cg-pro-api-key`; Jupiter `https://api.jup.ag/swap/v2`; Solana `SOLANA_RPC_URL` (Helius configured here).

## Methodology & formulas

- **Atomic conversion**: `amountAtomic = floor(usd / price * 10^decimals)` — decimals cross-checked CoinGecko vs Solana RPC; a mismatch is a conflict and `/api/exit` refuses to size trades rather than silently picking one (see below).
- **Estimated execution shortfall** = (USD sold − USDC received) / USD sold, computed from the Jupiter v2 quote itself against the CoinGecko spot reference price at fetch time. **Positive = cost** (you receive less than the reference size); **negative = price improvement** (the routed quote beat the spot reference price — a real market quote when spot is stale/lagging, not an error). The shortfall includes routing + price impact + the platform fee, because all of those are already inside the quote.
- **Reference price**: the CoinGecko spot price (`price_usd` from the plain token endpoint) at the response's `fetchedAt` timestamp. The USD size is computed from that price; Jupiter then quotes its own routed price, so quote-vs-spot drift is expected.
- **Effective price** = USDC received / tokens sold.
- **Fee**: per the official Jupiter docs ([order and execute](https://developers.jup.ag/docs/swap/order-and-execute)), the platform fee "is included in the quote and deducted automatically". The amount the wallet would receive is `totalOutputAmount` when present, else `outAmount` — `outUsd` is computed from that field (USDC, 6 decimals) and used as-is. `feeBps` is the total fee rate; `platformFee.feeBps` is Jupiter's portion of it. The `feeUsd` shown (`size × feeBps / 10000`) is **informational only and is never subtracted from `outUsd` again** — net proceeds = `outUsd`.
- **Jupiter `priceImpactPct`** is shown as reported — it is near-zero for these quotes and understates the true cost. The dashboard explains the difference and shows both.
- **Pool-only model** (labelled estimate, not a quote): single-pool constant-product, impact ≈ `2 × size / reserveUsd`, `out = size × (1 − impact)`. Shown only as a contrast to the routed Jupiter quote.
- **Exit ladder** (thresholds ≤ 1% / ≤ 2% / ≤ 5% / ≤ 10% estimated execution shortfall): live probe quotes at the requested sizes merged with a probe grid of $250 / $1,000 / $5,000 / $25,000 / $100,000, plus $200,000 only if the $100,000 probe still has shortfall ≤ 10%. Probes run sequentially ascending; probing stops at larger sizes once a probe's shortfall exceeds 10%, since every threshold is then bracketed. Each threshold is interpolated in log(size) space between the bracketing probes, then **verified with one live quote at the rounded estimate** (nearest $10, clamped $100–$200,000): if the verification quote's shortfall is ≤ the threshold the entry is `verified`; otherwise the entry is `observed` and reports the largest probe that satisfies the threshold. If the largest probe still satisfies the threshold the entry is `capped` — size is the largest probed size, i.e. "at least $X", **not a true maximum**. If even the smallest probe exceeds the threshold the entry is `below-minimum` (size null). No unverified interpolation is ever presented as a final answer.
- **Locked liquidity**: CoinGecko's `locked_liquidity_percentage` is documented as updated daily, but its unit is not stated explicitly. The `_percentage` suffix (the same convention as `pool_fee_percentage: "0.05"` = 0.05%) supports treating the raw value as a percent, so the app shows the raw value un-rescaled as % and notes this uncertainty in the UI and here — it does **not** silently rescale it.
- **Decimals conflict rule**: decimals are resolved CoinGecko → Solana RPC → known-token table. If CoinGecko and Solana RPC both report decimals and they differ, `/api/analyze` returns the data with `decimalsConflict: true` (the UI warns) and `/api/exit` throws an error naming both values instead of sizing trades. Wallet holdings with a conflict are excluded from trusted value and quotes.
- **Staleness**: 60s process-local TTL cache; only complete, healthy results are cached. Every response carries `fetchedAt` so the age of the reference price is visible.
- **Jupiter rate limits**: keyless 0.5 RPS / 30 RPM → 2.1s process-local spacing by default; optional `JUPITER_API_KEY` (free key 1 RPS) → 1.1s. Identical in-flight quotes are deduplicated, Retry-After / `x-ratelimit-reset` are respected, retries are bounded (max 15s wait), and the limiter does **not** coordinate separate serverless instances.
- Every API response carries `{data, source, fetchedAt, cacheHit}`; failures return `{error, errorType, retryable, source, fetchedAt}` — never a fabricated number.

## Known limitations (verified live 2026-12-07)

- **Holder endpoint**: the supported endpoint `/onchain/networks/solana/tokens/{mint}/top_holders` requires **Analyst plan or above** (up to 40 Solana wallet addresses with labels and USD values). Production is configured with `COINGECKO_API_PLAN=pro` (complimentary CoinGecko Analyst key); if run on a Demo key or after plan expiry, ExitReality automatically and transparently falls back to Solana RPC `getTokenLargestAccounts` (raw token accounts) without fabricating data.
- **Concentration semantics**: top_holders wallet labels and raw token-account shares are not verified beneficial ownership. One owner can control several accounts and program/liquidity-vault accounts may have unknown owners; account concentration can understate owner concentration and must not be read as an upper bound.
- **Solana RPC `getTokenLargestAccounts` unavailable on the public endpoint**: Solana's public mainnet endpoint disables this method by policy and answers every request with HTTP 429 "Too many requests for a specific RPC call"; waiting does not clear it. Concentration reports unavailable rather than fabricating shares. Use `SOLANA_RPC_URL` with a provider that serves `getTokenLargestAccounts` to enable it. `getTokenSupply`/`getTokenAccountsByOwner` were unaffected in the same window.
- **Pool id format**: CoinGecko pool ids arrive as `solana_<address>`; the `/pools/{pool}` and `/pools/{pool}/trades` endpoints need the raw address (verified live).
- **`/info` token variant returns `price_usd: null`** — the plain token endpoint is used instead.
- **Quote vs spot drift**: the USD size is computed from the CoinGecko spot price, while Jupiter quotes its own routed price. A quote can occasionally return slightly *more* than the input size (e.g. STONK $1k → +0.06% on 2026-12-07 07:29 UTC) — that is a real market quote, not an error.
- **Locked liquidity** for the STONK top pool is ~0.001% — surfaced honestly as a risk flag.
- Quotes are point-in-time; re-quote before any real trade. Not financial advice.

## Local QA tooling (2026-12-07)

- Browser QA used the installed Google Chrome via CDP. No browser binary or extra package was installed by this repository.
- Camoufox/Playwright instructions from the earlier VM handoff are **not** part of this distribution; do not run `scripts/install-camoufox-manual.py` (excluded from the submission-safe archive).
- **@solana/web3.js 3.2.1** — verification script dependency (`scripts/verify-solana-web3.mjs` verified live `getSlot` + `getTokenSupply` for STONK); runtime app RPC calls use lightweight native `fetch` JSON-RPC in `lib/solana.ts`.

## Security

- The CoinGecko key lives **only** in `.env.local` (0600), read server-side via `process.env.COINGECKO_API_KEY` inside Route Handlers. It is never sent to the client, never logged, never in any response body (integration tests assert this), and never committed (`.gitignore` covers `.env.local`, `node_modules`, `.next`).
- `.env.example` contains only placeholders (empty CoinGecko key, optional Jupiter key).
- Jupiter is keyless by default; an optional server-side `JUPITER_API_KEY` is read only in `lib/jupiter.ts` and never sent to the client. Solana RPC is configured via server-side `SOLANA_RPC_URL`. No signing, no transactions — all Jupiter calls are quote-only.
- `.env.local` is 0600 and excluded from all submission-safe archives; secret scans and `gitleaks` are run before packaging.

## Hackathon compliance

- CoinGecko API data is core to the product and is attributed with a linked **“Data by CoinGecko API”** on the dashboard, comparison section, report, embed card, and exported research brief.
- The project uses Solana: onchain token/pool/trade data and Solana wallet holdings are central; the payout unit is USDC. No transaction is executed by the app.
- No API keys are committed; `.env.example` ships without a key.
- **Live public deployment:** https://exitreality.vercel.app/ (Vercel Hobby, `$0`, Fluid Compute enabled, zero payment card, zero mock data). No paid services are required for the deployed runtime.
