# TailWatch — Solana long-tail risk scanner agent

An autonomous agent for the **Long Tail hackathon (AI Agents track)**. TailWatch
scans newly created Solana liquidity pools, researches each candidate, computes
a risk score (0–100) with a verdict (**Watch / Deep-dive / Avoid**), and writes
every decision to a traceable decision log. A second mode watches any Solana
wallet: it reads the wallet's token accounts, prices the holdings, and tracks
value against the first snapshot.

> Market data: **CoinGecko**. Risk scores, verdicts and PnL-vs-baseline are
> computed by TailWatch — they are **not** CoinGecko data. Nothing here is
> financial advice.

## Quick start

```bash
node --version   # >= 20 required
npm install
cp .env.example .env
npm run build
npm start        # listens on http://localhost:3000
```

Open `http://localhost:3000`. The agent runs its first scan ~2s after boot and
then every `SCAN_INTERVAL_MINUTES`. Click **Run scan now** to trigger a scan
manually. Paste a Solana wallet address under **Wallet watch** to monitor it.

## Configuration (`.env`)

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `COINGECKO_BASE_URL` | `https://api.coingecko.com/api/v3` | CoinGecko API base URL |
| `COINGECKO_API_KEY` | _(empty)_ | Analyst key. Empty = public mode; set = pro mode |
| `SCAN_INTERVAL_MINUTES` | `15` | Agent sense-loop interval |
| `SOLANA_RPC_URL` | `https://solana-rpc.publicnode.com` | Public Solana JSON-RPC endpoint (no key) |
| `DATA_DIR` | `./data` | Decision log + snapshots live here |

Pro mode: set `COINGECKO_BASE_URL=https://pro-api.coingecko.com/api/v3` and
`COINGECKO_API_KEY=<your Analyst key>`. The key is only ever read
server-side; it never appears in frontend code and `.env` is gitignored.

## How CoinGecko API is used

TailWatch is built on the CoinGecko Onchain API (network id: `solana`).

| Endpoint | Used for | Mode |
| --- | --- | --- |
| `GET /onchain/networks/solana/new_pools` | Sense: newest Solana pools (pages 1–2) | Public |
| `GET /onchain/networks/solana/trending_pools` | Sense: trending Solana pools | Public* |
| `GET /onchain/networks/solana/tokens/{address}` | Research: price, FDV, total reserve, launchpad graduation | Public* |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/day` | Research: real 30-day high–low range (volatility) | Public* |
| `GET /simple/token_price/solana` | Wallet mode: USD price for known mints | Public |
| `GET /simple/price` | Wallet mode: SOL/USD price | Public |
| `GET /onchain/pools/megafilter?networks=solana&checks=good_gt_score` | Sense: server-side quality screen | **Analyst key only** |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | Research: top-10 holder concentration | **Analyst key only** |
| `GET /onchain/networks/solana/tokens/{address}/top_traders` | Research: smart-money flow | **Analyst key only** |

\* Public rows are served by CoinGecko first, with a **GeckoTerminal fallback**
(`api.geckoterminal.com/api/v2`, CoinGecko's own onchain data product, same
response shapes). Verified 2026-12-10: keyless calls to `api.coingecko.com`
onchain endpoints are **not reliably served** — the origin returns 401 and a
200 only arrives when Cloudflare happens to serve a cached copy (same URL
returned 200, then 401 45 seconds later). The fallback keeps the agent working
without a key, and every decision records which host actually served the data.

Keyless limits observed (2026-12-10): `/simple/token_price` allows **1
contract address per call** (wallet mode therefore prices at most 5 mints per
check); the shared CoinGecko/GeckoTerminal quota is tight, so the client
throttles public calls (3s gap), caches aggressively, and treats 429 as
"keep what we have, retry next cycle" instead of failing the scan.

## How Solana is used

- **Network:** all pool/token queries use the Solana network id (`solana`).
- **Pools:** every scored candidate is a Solana liquidity pool (pump.fun,
  Raydium, etc.) — pool address, DEX, creation time, FDV, reserve, volume and
  trader counts all come from Solana pool data.
- **Wallet mode:** holdings are read from Solana itself via public JSON-RPC
  `getTokenAccountsByOwner` (SPL Token program
  `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` and Token-2022
  `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`) plus `getBalance` for native
  SOL, with fallback across RPC endpoints. No wallet connection or signature
  is ever requested — it is read-only monitoring of a public address.

## How the agent decides

Sense → research → decide → log, every `SCAN_INTERVAL_MINUTES`:

1. **Sense:** fetch new pools (+ trending pools; + megafilter in pro mode).
2. **Research:** score every pool from its real attributes; enrich the top 3
   by 24h volume with token info + OHLCV.
3. **Decide:** risk score 0–100. Verdicts: **Avoid ≥ 65**, **Deep-dive 40–64**,
   **Watch < 40**. Each factor cites the exact field it came from.

| Factor | Points | Source field |
| --- | --- | --- |
| Pool age < 1h / < 6h / < 24h | 25 / 15 / 8 | `pool_created_at` |
| Liquidity unknown / < $1k / < $10k | 15 / 12 / 6 | `reserve_in_usd` (or token `total_reserve_in_usd`) |
| Unique traders (24h) ≤ 2 / ≤ 5 / ≤ 10 | 15 / 10 / 5 | `transactions.h24.unique_traders` |
| Buys with zero sells | 10 | `transactions.h24.buys/sells` |
| Sell share < 10% | 5 | `transactions.h24.buys/sells` |
| Volatility: \|24h\| > 50% / > 25%, \|5m\| > 20% | up to 15 | `price_change_percentage` |
| FDV / 24h volume > 100× | 10 | `fdv_usd`, `volume_usd.h24` |
| OHLCV 30d range > 100% / > 50% | 10 / 5 | `ohlcv_list` |
| Bonding curve < 50% graduated | 5 | `launchpad_details.graduation_percentage` |
| GT Score < 30 / < 60 *(pro)* | 10 / 5 | token `gt_score` |
| Mint / freeze authority active *(pro)* | 10 / 5 | token `mint_authority` / `freeze_authority` |
| Top-10 holders > 50% / > 30% *(pro)* | 10 / 5 | `top_holders` |

4. **Log:** every decision is appended to `data/decisions.jsonl` (latest 500)
   with score, factors, sources and the pro signals that were unavailable in
   public mode. `data/latest.json` holds the latest scan summary.

**Wallet mode:** holdings are priced with CoinGecko (`/simple/token_price`,
pool prices from the latest scan, `/simple/price` for SOL). Unpriced holdings
are shown as unpriced — never as zero. PnL is measured against the first
TailWatch snapshot of that wallet (there is no on-chain cost basis).

## Public-mode degradation (no API key)

Without a key, these pro features are unavailable and the UI says so:
trending pools still work (via GeckoTerminal), but **megafilter, GT Score,
mint/freeze authority and top holders/traders are skipped** and listed under
"Not available in this mode" on every affected decision. The score is computed
only from available signals — nothing is invented to fill the gaps.

## API

| Route | What it does |
| --- | --- |
| `GET /api/status` | Mode, base URL, scan interval, last scan, uptime |
| `POST /api/scan` | Run a scan now, returns the scan summary |
| `GET /api/latest` | Latest scan summary + decisions |
| `GET /api/decisions?limit=50` | Recent decision-log entries (newest first) |
| `GET /api/wallet/:address` | Wallet holdings report with prices + baseline PnL |

## Screenshots

Captured 2026-12-10 from the running app at `http://localhost:3000`
(headless Chromium, real live data — no mockups).

![Dashboard — live scan, 60 pools scored](screenshots/01-dashboard.png)
*Dashboard: verdict chips and the latest verdict cards.*

![Verdict card expanded — factors, values, sources](screenshots/02-verdict-expanded.png)
*A verdict card with its reasons expanded: every factor, its points, its value
and the exact CoinGecko field it came from — plus the pro signals that are
unavailable without an API key.*

![Wallet watch — holdings priced, PnL vs baseline](screenshots/03-wallet.png)
*Wallet watch: 460 token accounts read from Solana RPC, priced with CoinGecko,
total value and change vs the first snapshot. Unpriced holdings are shown as
unpriced, never as zero.*

![Full page — decision log](screenshots/04-full-page.png)
*Decision log: every verdict with its top reason.*

## Demo video

[`demo/tailwatch-demo-live.mp4`](demo/tailwatch-demo-live.mp4) — 133 s, 1280×720 live screen recording (real scan, real wallet lookup; the earlier 108 s slideshow walkthrough is kept locally only)
assembled from the live screenshots above (title → dashboard → verdict reasons
→ wallet watch → decision log). It is a captioned walkthrough, not a live
screen capture; a live-recorded version can be made from the running app.

## Project layout

```
src/
  config.ts     env loading (key never leaves the server)
  coingecko.ts  CoinGecko client + GeckoTerminal fallback, throttle, cache
  scoring.ts    risk-score model (pure functions, every factor cited)
  solana.ts     Solana JSON-RPC client (wallet mode)
  agent.ts      sense → research → decide → log loop + wallet checks
  server.ts     Express server + /api/* routes
public/         static frontend (no build step)
data/           decisions.jsonl, latest.json, wallet-snapshots.jsonl (runtime)
```

## License

MIT
