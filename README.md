# Esvane — Binance Spot Testnet Execution Guard

Esvane is an Even Realities G2 companion for glanceable Binance Spot Testnet session awareness and a guarded, user-controlled order workflow. The private phone companion handles exchange setup, risk limits and order drafting; the G2 is the intended review and explicit confirmation surface.

## Release status — 2026-11-26

The API and phone companion are deployed. The G2 application is now registered in Even Hub and its first build is uploaded as a **Private** build.

- API: deployed to the existing VPS service.
- Phone companion: deployed and promoted to https://esvane.vercel.app/setup.
- Even Hub developer account: authenticated; developer role confirmed.
- Even Hub app: registered as Esvane, package ID com.headsup.spotguard.
- First G2 build: version 0.1.0, build ID 163176, 43,847 bytes; uploaded successfully and verified as Private.
- Beta channel: none. Public channel: none. No promotion or public publishing occurred.
- Store icon: Even Hub default placeholder was used. Replace it before any public submission; no custom logo has been approved.
- Physical G2: no glasses are available. Optical rendering, firmware, native touch hit-testing and locked-phone lifecycle remain unverified. This is a disclosed hardware limitation, not a software-validation failure.
- Telegram Bot API and personal-account MTProto adapters are implemented locally, but no Telegram credentials have been configured, no account has been connected and no real message has been ingested. MTProto login and dialog/source selection are hard-gated off in code until official sponsored-message support is implemented.
- Deterministic signal extraction, source provenance, 24-hour retention, companion inbox and G2 Signals/Signal Detail screens are implemented locally; this code is not deployed to the VPS or promoted in Even Hub.
- No actual Binance order was sent during this release.

## Current implementation

- Binance Spot Testnet connection, Auth0 ownership and G2 pairing.
- Authenticated, read-only session context and a separately authorized, revocable per-device trade capability.
- Phone companion controls for selected-pair settings, user-authored price alerts, mandatory spread/notional risk limits, per-device trade-access approval/revocation and user-authored BUY/SELL LIMIT GTC drafts.
- Backend validation of immutable previews against fresh Binance Spot Testnet market/account state, exchange filters and user-configured limits.
- Single-use, idempotent confirmation and reconciliation for ambiguous submit/cancel outcomes.
- G2 views: Session Pulse, Market, Account, Activity, Alerts, Trade, Signals and Signal Detail.
- SDK-backed event parsing with fail-closed exact-container routing. Missing/malformed click event types cannot confirm an order.

The deployed trade capability is not enabled for any device. The existing G2 session remains exactly session:read. No order can be submitted without a separately approved G2 capability, a fresh immutable preview and an explicit G2 confirmation.

## Release evidence

| Area | Result |
|---|---:|
| API regression, local Telegram-inclusive suite | 109/109 PASS |
| Existing production/VPS API regression | 94/94 PASS (previous deployed release) |
| G2 regression | 41/41 PASS |
| Companion regression | 2/2 PASS |
| Combined current local regression | 152/152 PASS |
| Full API dependency audit | 0 vulnerabilities reported |
| G2 hosted build | PASS |
| Companion static build | PASS |
| VPS API deployment | PASS; rollback backup retained |
| SQLite integrity | ok; production migration 3 applied; local migration 4 tested |
| Existing active exchange connection | 1 preserved |
| Active G2 read-only session | 1; scope session:read |
| Paired-device records | 3 |
| Enabled trade devices / capabilities | 0 / 0 |
| Trade intents / exchange orders | 0 / 0 |
| Vercel production deployment | READY and promoted |
| Public setup/API smoke | HTTP 200 / expected unauthenticated 401 |
| Even Hub app | Registered; package com.headsup.spotguard |
| Even Hub build | 0.1.0 / ID 163176 / Private / 43,847 bytes |
| Local G2 candidate | 0.2.0 / 44,961 bytes / not uploaded |
| Telegram API integration | implemented locally; not configured or deployed |
| Beta / public channels | None / None |

Vercel project: vermax/esvane. Verified production alias: https://esvane.vercel.app. VPS API: https://caraxes-api.tail5a7dd1.ts.net. Vercel rewrites only /api/v1/* to the VPS backend; the API and SQLite database are not hosted on Vercel.

The corrected VPS deployment passed all 94 API tests, applied the additive trade-execution migration, preserved the existing account and session, and removed the one-time legacy ownership-claim bootstrap. A failed first deployment attempt automatically rolled back successfully; the successful deployment backup remains at /var/backups/spotguard/trade-phase1-20261126T160357Z.

The temporary Vercel automation bypass used for deployment verification was revoked after testing. Vercel SSO protection remains enabled for deployment URLs.

## G2 views

1. Session Pulse — selected pair, last price, 24-hour change, bid/ask, spread, base/quote balances, open-order/fill counts and PnL availability.
2. Market — quote, spread, 24-candle grayscale sparkline and scrollable bid/ask depth.
3. Account — selected-pair balances and non-zero Spot holdings.
4. Activity — account-wide open orders and recent fills for the selected pair.
5. Alerts — configured thresholds and foreground-session state.
6. Trade — immutable order preview, risk summary and explicit confirmation capture.
7. Signals — recent selected-source Telegram cards and parser state.
8. Signal Detail — source, timestamp, explicit parsed fields, excerpt and scroll navigation.

Market quotes target a 5-second refresh; chart/depth 10 seconds; balances/fills 15 seconds; account-wide open orders 30 seconds. Cached values are never represented as fresh; data states are LIVE, STALE, OFFLINE or PARTIAL.

## Telegram integration status

- Bot API: authenticated webhook secret, one-time private identity link, membership-based source discovery, group visibility warnings, explicit per-source enable/pause/revoke and edit-aware selected-source ingestion.
- MTProto: QR login, two-step verification, encrypted server-side session storage, metadata-only conversation discovery, explicit source selection, allowlist checks before message-body access, disconnect and revocation are implemented locally. New login, dialog discovery and source-selection routes are hard-gated off until official sponsored-message support and policy review pass.
- Parser: deterministic rules only. Explicit pairs, BUY/SELL, entry, stop, targets, timeframe and leverage are retained as typed fields; conflicting directions, multiple pairs, entry ranges and unsupported instructions remain NEEDS_REVIEW.
- Signal handling: update deduplication, edit reconciliation, source attribution, source links where available, provider-flagged sponsored/paid-post indicators are labelled and excluded from signal parsing, 24-hour expiry with startup/five-minute cleanup and immediate content clearing on dismissal or source revocation.
- Companion: connector setup, QR/2FA flow, source management, signal review and Telegram-to-order-draft handoff. Drafts preserve source_signal_id and TELEGRAM origin; no signal can execute an order.
- G2: Signals inbox and scrollable Signal Detail screens added without changing the six existing screens or the one-tap trade-confirmation gate.
- Library: Teleproto 1.234.0 and QRCode are pinned dependencies. The MTProto adapter is isolated and replaceable; account-level client/API restrictions remain a real-world acceptance risk.
- Configuration: set TELEGRAM_API_ID / TELEGRAM_API_HASH from the project's own my.telegram.org app and TELEGRAM_BOT_TOKEN from BotFather, plus a random webhook secret and exact HTTPS webhook URL. Never commit or paste these credentials into chat.
- Not yet proven: real Bot API webhook delivery, a real MTProto login, live selected-source updates, MTProto sponsored-message behavior and Telegram policy acceptance. No credentials or account sessions are currently configured.
- Telegram API policy gate: Telegram requires third-party client apps that expose channel content to support and display official sponsored messages; the documented flow uses messages.getSponsoredMessages, a five-minute cache, view reporting and click reporting. Esvane does not yet retrieve or display those official ads, so MTProto channel access is not release-compliant.
- Telegram also requires the app to use its own api_id and prominently disclose Telegram API use in its app-store description and in-app intro. An in-app Telegram API disclosure banner is now present; the final app-store description and legal review still require approval.
- Telegram API terms prohibit using Telegram data to train or develop AI/ML systems and prohibit tampering with read-status behavior. Esvane sends no Telegram content to AI/ML systems and does not intentionally alter read receipts.

## Security and execution boundary

- Binance API credentials are encrypted at rest; decrypted buffers are zeroized after provider reads.
- The G2 receives only a scoped session token, never the Binance API secret.
- Trade access is a separate 12-hour, per-device capability and does not expand the read-only session.
- Trade parameters are user-authored. Spread and per-order notional caps are mandatory.
- A confirmation token is single-use and bound to an immutable preview. Changed or expired state invalidates the preview.
- Ambiguous submit/cancel outcomes require provider reconciliation; blind retry is not allowed.
- Spot Testnet only. No mainnet/live-money execution, margin, futures, leverage, transfers or withdrawals.
- No trade capability was enabled; no order or intent was created.
- Telegram content is not sent to any AI/ML service. Unselected MTProto message bodies are discarded before content processing; no account-wide history import is performed.
- MTProto login carries account-level risk. The companion requires explicit acknowledgment and explains how to revoke the session from Telegram Active Sessions.
- Official sponsored-message support for MTProto remains an open compliance gate; do not claim full Telegram policy acceptance until verified.

## Repository layout

- apps/api — Node API, encrypted credential store, Binance Spot Testnet adapter, session context and trade execution services.
- apps/companion — static phone companion frontend and Vercel routing.
- apps/g2 — Even Hub SDK application and simulator/event-routing tests.
- .hackathon/private/implementation — private release, deployment and evidence records.

## Local development

Requirements: Node.js 24 or newer.

1. Copy apps/api/.env.example to apps/api/.env.local.
2. Generate fresh independent encryption and setup-access keys. Keep secrets in .env.local; never commit them.
3. Start the API:

~~~powershell
npm --prefix apps/api run dev
~~~

4. Open http://127.0.0.1:8787/setup.
5. Install G2 dependencies and run the simulator using apps/g2/scripts/validate-build-config.mjs and apps/g2/vite.config.js.

Hosted G2 build:

~~~powershell
$env:VITE_G2_BUILD_TARGET = "hosted"
$env:VITE_API_BASE_URL = "https://esvane.vercel.app"
npm --prefix apps/g2 run build
~~~

Companion build:

~~~powershell
npm --prefix apps/companion test
npm --prefix apps/companion run build
~~~

Test commands:

~~~powershell
npm --prefix apps/api test
npm --prefix apps/g2 test
npm --prefix apps/companion test
~~~

## Remaining release gates

- Review the private Even Hub app listing and replace the default placeholder icon before any public submission.
- Continue software-only simulator and API integration validation; no physical G2 is available for optical, firmware, native touch, locked-phone or hardware lifecycle testing.
- Review the local G2 0.2.0 candidate and upload it as a new build of the existing Even Hub app only after separate approval; do not create a duplicate app.
- Any actual Binance Spot Testnet order lifecycle rehearsal requires separate explicit authorization. No order was sent during this deployment.
- Configure Telegram API credentials and BotFather token in the VPS environment; deploy the local migration 4 and connector code only after separate release approval.
- Perform live Bot API webhook, identity-link, membership and group-privacy tests; perform a real MTProto QR/2FA, selected-source and revocation test.
- Verify Telegram API policy, especially MTProto sponsored-message visibility and the account-level implications of a third-party client integration.
- PnL remains unavailable until complete fills, starting inventory and fee/basis reconciliation are proven.
- Judge guide, end-to-end demo film, official hackathon submission verification and submission receipt remain outstanding.

The app and first build (0.1.0) remain registered as a Private Even Hub build. The new 0.2.0 package is local only and has not been uploaded. No Telegram deployment, Telegram account connection, beta promotion, public store publication, hardware acceptance or hackathon submission has occurred.
