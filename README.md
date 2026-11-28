# Esvane

**Your trading session, in focus.**

Esvane is an Even Realities G2 companion that brings Binance Spot Testnet market context, account awareness, alerts and source-linked Telegram signals into a glanceable workflow. When the user chooses to act, Esvane prepares and validates a Spot Testnet order draft, shows the exact preview on G2, and requires an explicit G2 confirmation before anything can reach Binance.

Built for **Heads Up: Even Realities Hackathon — Exchanges & Stocks**, using **Binance** as the primary track integration. Esvane also includes a production Telegram integration for the **Best Telegram Integration** special prize.

## Try it

- **Live product:** https://esvane.vercel.app/
- **No-login judge demo:** https://esvane.vercel.app/demo
- **Authenticated companion:** https://esvane.vercel.app/setup

The public demo uses the real companion shell and live public Binance Spot Testnet market charts. Private/account-bound values are clearly labelled sample data and all mutating controls are disabled.

## Why Esvane

A trading session is spread across prices, balances, open orders, fills, alerts and incoming signals. Constantly switching between those surfaces is exactly the kind of friction a glanceable display can remove.

Esvane keeps the G2 focused on three things:

1. **Know the session** — selected market, spread, balances, orders, fills and freshness.
2. **Review the source** — Telegram signals retain provenance and are deterministically parsed; unknown fields stay unknown.
3. **Act deliberately** — Binance filters, available balance and user-configured spread protection are checked before an immutable G2 preview can be confirmed.

Signals never authorize orders. The final action remains the user's.

## Judge path

For the fastest review:

1. Open **https://esvane.vercel.app/demo**.
2. Explore **Overview** and **Trading** for the session picture and live Testnet chart.
3. Open **Telegram** to see source-linked parsed signals.
4. Open **G2 Device** and **Sessions** to inspect the simulator/trade-access and spread-protection boundaries.
5. The actual G2 app mirrors the same workflow in eight 576x288 monochrome views: Session Pulse, Market, Account, Activity, Alerts, Trade, Signals and Signal Detail.

The authenticated production path additionally connects a real Binance Spot Testnet account and the production Telegram bot.

## Core workflow

```text
Binance Spot Testnet + Telegram
            |
            v
      Esvane backend
  read/account/source context
            |
            v
     Companion review
 edit draft + spread protection
            |
            v
      G2 exact preview
            |
     explicit confirmation
            |
            v
    Binance Spot Testnet
            |
            v
 provider-confirmed result
```

### Binance

- Public and authenticated Spot Testnet market/account context.
- BUY/SELL LIMIT GTC drafts only.
- Fresh immutable preview before confirmation.
- Native Binance symbol, price, quantity, notional, order-count and position filters.
- Available-balance validation.
- User-configurable maximum spread protection.
- No app-defined maximum order-size cap.
- Single-use, idempotent confirmation.
- Ambiguous submit/cancel outcomes are reconciled with Binance instead of blindly retried.

### Even Realities G2

- Built with `@evenrealities/even_hub_sdk` 0.0.16.
- Designed and tested at the G2 576x288 monochrome display boundary.
- Eight glanceable screens.
- Exact-region, state-gated trade confirmation.
- Duplicate taps, malformed events, expired previews and wrong regions fail closed.
- Foreground-only alert behavior; no background-notification claim.
- Hackathon demo/acceptance uses the **Even Hub Simulator**, as permitted by the event.

### Telegram

Production Bot API integration includes:

- One-time Telegram identity linking.
- A linked **private signal inbox**: paste or forward a signal directly to `@esvane_bot`.
- Optional selected channels/groups.
- Authenticated webhook with update deduplication and edit reconciliation.
- Source attribution and expiry.
- Deterministic parsing only — pair, BUY/SELL, entry, stop, targets, timeframe and stated leverage are extracted only when explicit.
- Conflicts and unsupported instructions remain `NEEDS_REVIEW`.
- Telegram signals can seed an editable draft but can never execute a trade.

The optional MTProto account-sync implementation is privacy-gated and disabled in production.

## Safety model

- **Spot Testnet only.** No live-money/mainnet trading.
- No withdrawals, transfers, margin, futures or custody.
- Binance credentials stay server-side and are encrypted at rest.
- Decrypted credential buffers are zeroized after provider calls.
- G2 receives scoped session/capability tokens, never exchange secrets.
- Read access and trade access are separate; trade access is revocable and per-device.
- Auth0 owns companion identity and connection access.
- Spread protection must be configured before a draft can advance to preview.
- Telegram content is treated as untrusted source material, never as execution authority.
- Esvane does not provide financial advice or promise returns.

## Current verification

Final release gate on **28 November 2026**:

| Check | Result |
|---|---:|
| API regression | **118 / 118 PASS** |
| Companion regression | **5 / 5 PASS** |
| G2 regression | **43 / 43 PASS** |
| Combined | **166 / 166 PASS** |
| Companion production build | **PASS** |
| G2 hosted build | **PASS** |
| G2 manifest production-origin match | **PASS** |
| Public Demo Mode E2E | **PASS** |
| Demo private API requests | **0** |
| Production Telegram real-message E2E | **PASS** |
| Production runtime errors after release | **0 observed** |

A real production Telegram Desktop message:

```text
BUY BTCUSDT ENTRY: 65000 SL: 64000 TP1: 68000
```

was received by `@esvane_bot`, routed through the production webhook, owner-scoped to the linked private inbox, and parsed by Esvane as a `BTCUSDT / BUY / 65000 / READY_FOR_ORDER_DRAFT` signal. No exchange order was submitted during that Telegram test.

Separate simulator/provider rehearsals verified the guarded G2-confirmed Binance Spot Testnet order lifecycle. Testnet uses virtual funds only.

## Repository layout

```text
apps/
  api/        Node.js API, Auth0 ownership, Binance adapter,
              Telegram ingestion, trade validation and persistence
  companion/  Public landing, no-login demo and authenticated companion
  g2/         Even Hub SDK application, simulator and event-routing tests
```

## Local setup

### Requirements

- Node.js 24+
- npm
- Even Hub Simulator (installed from the G2 package dependencies)
- Optional for authenticated flows: your own Auth0 application, Binance Spot Testnet credentials and Telegram bot configuration

Install:

```bash
npm --prefix apps/api ci
npm --prefix apps/companion ci
npm --prefix apps/g2 ci
```

Copy the example environment files and fill **your own** values. Never commit real secrets.

```text
apps/api/.env.example
apps/companion/.env.example
```

Build and test:

```bash
npm --prefix apps/api test
npm --prefix apps/companion test
npm --prefix apps/companion run build
npm --prefix apps/g2 test
```

Hosted G2 build:

```bash
VITE_API_BASE_URL=https://esvane.vercel.app npm --prefix apps/g2 run build
```

On PowerShell:

```powershell
$env:VITE_API_BASE_URL = "https://esvane.vercel.app"
npm --prefix apps/g2 run build
```

Run the G2 dev server and simulator in separate terminals:

```bash
npm --prefix apps/g2 run dev
npm --prefix apps/g2 run sim
```

## Hackathon build disclosure

Before the official build window, the project performed **concept/track validation**, an independent Binance Spot Testnet feasibility probe (account read/order lifecycle), and an Even Hub SDK/simulator smoke test. Those experiments established feasibility; the submitted Esvane application, backend, G2 screens, companion, Telegram integration, production hardening and judge experience were built during the hackathon build period.

The repository's implementation commits begin on **26 November 2026**, inside the official build window.

## Known boundaries

- The hackathon submission is demonstrated and validated with the **Even Hub Simulator**; it does not claim physical-device optical/firmware testing.
- Spot Testnet state can reset because it is a test environment.
- PnL is shown only when the required basis/fill data is sufficient; otherwise it remains unavailable.
- Production MTProto account sync is disabled; the Bot API private inbox and selected bot-visible sources are the supported production Telegram path.
- The landing page credits third-party photography and the Even Realities G2 product imagery used for presentation.

## Built with

Even Realities G2 / Even Hub SDK · Binance Spot Testnet · Telegram Bot API · Auth0 · Node.js · SQLite · Vercel
