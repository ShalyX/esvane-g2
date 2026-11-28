# Esvane - Submission Sheet

## One-line pitch

Esvane turns Even Realities G2 into a focused Binance Spot Testnet session companion: see market and account context, review source-linked Telegram signals, validate a draft, then explicitly confirm the exact action on G2.

## Track

**Primary:** Exchanges & Stocks

**Primary integration:** Binance Spot Testnet

**Special prize:** Best Telegram Integration

## Problem

Trading context is fragmented across market prices, balances, open orders, fills, alerts and incoming signal sources. That fragmentation forces constant screen switching and makes it easy to act without seeing the full session state.

## Target user

An active trader who wants the important state of a Binance Spot session available at a glance, while keeping precise setup and deliberate action control in the companion.

## How it works

1. Esvane reads selected Binance Spot Testnet market/account context.
2. Telegram signals arrive through the linked `@esvane_bot` private inbox or selected bot-visible sources and retain provenance.
3. The companion lets the user review/edit a LIMIT GTC draft and configure maximum spread protection.
4. The backend validates fresh Binance state, exchange filters and available balance.
5. G2 shows an immutable exact preview.
6. Only explicit G2 confirmation can submit the Testnet order.
7. The provider-confirmed result is reconciled back into the session.

## Judge links

- Product: https://esvane.vercel.app/
- No-login demo: https://esvane.vercel.app/demo
- Repository: https://github.com/ShalyX/esvane-g2
- Demo video: https://github.com/ShalyX/esvane-g2/releases/download/v0.2.0-hackathon/esvane-judge-film-v1.mp4
- Release page: https://github.com/ShalyX/esvane-g2/releases/tag/v0.2.0-hackathon
- Optional .ehpk: https://github.com/ShalyX/esvane-g2/releases/download/v0.2.0-hackathon/esvane.ehpk

## Judge path

Open the no-login demo and move through:

**Overview -> Trading -> Telegram -> G2 Device -> Sessions -> Alerts -> Security**

The demo reuses the production companion UI and live public Binance Spot Testnet chart feed. Account-bound data is explicitly marked sample data; all mutations are disabled.

## Why G2 matters

Esvane is not a phone dashboard squeezed onto glasses. The G2 application reduces the session into eight short monochrome views and makes the final confirmation a deliberate, state-gated wearable interaction.

## Read + act proof

- Reads real Binance Spot Testnet market/account state in authenticated production.
- Reads real linked Telegram Bot API messages.
- Real Telegram Desktop -> production webhook -> Esvane parsing E2E passed.
- Separate G2 simulator/provider rehearsals verified an explicit user-confirmed Spot Testnet order lifecycle.
- Testnet virtual funds only.

## Safety

No live money; no custody; no withdrawals/transfers; no autonomous or signal-triggered execution. Exchange secrets remain server-side. Trade access is separate and revocable. Drafts fail closed without configured spread protection, fresh provider state and a valid G2 confirmation.

## Final release gate

- API: 118/118
- Companion: 5/5
- G2: 43/43
- Combined: 166/166
- Production builds: PASS
- Public Demo E2E: PASS
- Real Telegram production E2E: PASS
- Demo film: 90.000 seconds, 1920x1080, 30fps, H.264/AAC
- G2 package: Esvane 0.2.0, SDK 0.0.16, min app 2.2.10

## Build-window disclosure

Pre-window work was limited to concept/track validation, a standalone Binance Spot Testnet feasibility probe and an Even Hub SDK/simulator smoke test. The submitted Esvane product implementation was built during the hackathon period.
## Even Hub API feature requests

1. **Simulator input parity with hardware** - expose deterministic injection for exact-region tap, ring and gesture events using the same SDK payloads emitted by G2 hardware. This would remove the current gap where generic simulator input cannot reproduce every captured interaction region.
2. **Headless/scriptable simulator control** - provide an official automation interface for navigation, input and screenshots so G2 apps can run repeatable CI end-to-end tests instead of relying on manual simulator control.
3. **Official device-health telemetry** - expose bounded battery, connection, firmware and display-readiness state so companion apps can distinguish real device health from application/session state without inventing telemetry.
4. **Standard companion authentication bridge** - provide a documented OAuth/deep-link handoff between an external companion login and the Even Hub WebView, including secure callback state transfer, to reduce custom pairing/auth plumbing.
5. **Lightweight native chart primitive** - add a bounded line/sparkline drawing primitive optimized for the 576x288 display so market and sensor apps can render compact trends without encoding chart pixels as images.

