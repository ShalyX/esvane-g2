# Esvane ? public site and authenticated companion

This project builds two browser surfaces for Esvane:

- / ? the public product landing page.
- /setup ? the Auth0-authenticated companion workspace with Overview, Trading, G2 Device, Sessions, Telegram, Alerts and Security views.

The Even Realities G2 on-glasses application is a separate product surface. Its source and permissions remain in apps/g2.

## Hosted architecture

- Vercel project root: apps/companion
- Framework: Other / static output
- Build command: node build.mjs
- Output directory: dist
- /setup rewrites to setup.html.
- /api/v1/* rewrites to the separately hosted Esvane API. The browser uses the same-origin Vercel path; backend credentials and exchange secrets are not embedded in the frontend.
- Production and Preview builds require AUTH0_DOMAIN, AUTH0_CLIENT_ID and AUTH0_AUDIENCE. The Auth0 client secret is never a browser build input.
- dist/, .env*, .vercel/, node_modules/ and test files are excluded from the upload; Vercel runs the build itself.

## Local validation

From this directory, run:

    npm test

The suite validates the public/companion build split, routing and non-embedding of a backend origin or client secret.

The API service and its tests live in apps/api. The G2 application and tests live in apps/g2.

For a hosted G2 build, set VITE_API_BASE_URL=https://esvane.vercel.app; apps/g2/app.json must whitelist exactly that origin.

## Production deployment

From this directory, using the linked vermax team project:

    vercel deploy --prod --yes --scope vermax

Production URL: https://esvane.vercel.app

Latest verified production deployment: dpl_FAqL5uXVPikLa4vethYjd6KALcq6 (READY, 28 November 2026).

## Product and safety boundaries

- Binance Spot Testnet only; no live-money trading claim.
- Binance credentials stay encrypted server-side and never go to the G2 client.
- Telegram messages are untrusted source material, not execution instructions.
- The companion prepares and manages drafts; it does not silently submit orders.
- G2 order submission requires a separately authorised trade capability and explicit user confirmation.
- Missing user risk caps fail closed. Never supply defaults or invented account values.
- Hosted personal-account/MTProto Telegram sign-in remains disabled during acceptance; Bot API linking is available.
