# LP Lens — Solana LP Position Planner

Paper-only planner for Solana liquidity pools. Pick a real pool, enter a deposit
and a lookback window, and see impermanent loss vs holding, estimated fee
income, net outcome, and risk flags — all computed from live CoinGecko onchain
data. No trading, no wallet connection, no real money.

Built for **Long Tail** (Solana × CoinGecko API × Superteam hackathon),
**Trading & Financial Markets** track.

## Run it

```bash
npm install
cp .env.example .env
# put your CoinGecko API key in .env as COINGECKO_API_KEY=...
npm start
# open http://localhost:3000
```

The server proxies CoinGecko calls (`/api/coingecko/*`) so the key stays
server-side and never appears in frontend code. The frontend is vanilla
HTML/CSS/JS in `public/` — no build step.

## Deploy (Vercel, free)

The repo includes a Vercel adapter (`api/index.js` + `vercel.json`): import
the repo in Vercel, set the `COINGECKO_API_KEY` environment variable to your
CoinGecko API key, and deploy. No other config is needed.

## What it does

1. **Pool picker** — trending Solana pools plus a megafilter screen
   (liquidity ≥ $10k, good GT score), or paste any Solana pool address.
2. **Impermanent loss** — from real daily pool OHLCV candles. A $D deposit split
   50/50 at the start price: HODL value = (D/2)·(r+1), LP value = D·√r, where
   r is the end/start price ratio. IL = LP/HODL − 1.
3. **Fee estimate** — daily fees = 24h volume × fee tier × (deposit / pool
   liquidity). The fee tier is an assumption you can change (default 0.25%);
   the UI shows the formula and calls the result an estimate. APR is the
   daily figure annualised.
4. **Net outcome** — (LP value + estimated fees) vs HODL and vs the deposit,
   in $ and %, with an LP-vs-HODL chart over the window.
5. **Risk flags** — low liquidity, concentrated top holders, mint/freeze
   authority still active, low GT score, very new pool, high volatility.
   Each flag states its reason and the data behind it.

## How CoinGecko API is used

Base URL `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`
(server-side only).

| Need | Endpoint |
|---|---|
| Trending pools | `GET /onchain/networks/solana/trending_pools?include=base_token,quote_token,dex&duration=24h` |
| Screen pools | `GET /onchain/pools/megafilter?networks=solana&reserve_in_usd_min=10000&checks=good_gt_score` |
| Price history (IL + chart) | `GET /onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=90` |
| Token safety (GT score, mint/freeze authority) | `GET /onchain/networks/solana/tokens/{address}/info` |
| Holder concentration | `GET /onchain/networks/solana/tokens/{address}/top_holders` |
| Live prices | `GET /onchain/simple/networks/solana/token_price/{addresses}` |

Responses are cached server-side for 30 seconds per URL. Data is attributed
wherever shown: "Data by CoinGecko API".

## How Solana is used

Every pool, token and price in the app is a real Solana onchain asset:
pool addresses, token mints and pool reserves come from CoinGecko's Solana
onchain index. The planner models a 50/50 two-token Solana pool position
(constant-product AMM maths) and reads pool age, liquidity and holder
distribution from Solana onchain data. No transaction is ever sent — this is
a paper planner.

## Scores and decisions

All scores, labels, risk flags and trading decisions are computed by LP Lens
code from the data above — they are not CoinGecko fields. Fee income is an
estimate, not a promise: it assumes the selected fee tier applies to all
24h volume and that volume stays flat. Not financial advice.

## Screenshots

![Trending Solana pools](screenshots/pools.png)

![Pool analysis: impermanent loss, fee estimate, LP-vs-HODL chart and risk flags](screenshots/result.png)

Screenshots taken 2 Dec 2026 from the live app with real CoinGecko data
(CLAUDIA / SOL pool, 30-day lookback).
