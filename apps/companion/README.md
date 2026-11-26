# Private companion frontend — Vercel static deployment preparation

This is a static companion frontend only. It does NOT run the Binance API, store encrypted credentials, or host Telegram workers.

Local development is served by the Node API at http://127.0.0.1:8787/setup (same-origin requests). The build source has an empty API_ORIGIN default for this local mode.

## Offline validation (non-deploying)

From apps/companion:

  npm test

This test suite checks exact HTTPS URL validation, CSP, static routing and non-embedding of secrets. The test uses https://api.example.invalid, a deliberately non-routable test host, and creates a git-ignored dist/ directory.

## Vercel target

- Root Directory: apps/companion (relative to repository root)
- Framework: Other / none
- Build Command: node build.mjs
- Output Directory: dist
- Build environment variable: COMPANION_API_ORIGIN=https://THE_APPROVED_VPS_BACKEND_ORIGIN
- vercel.json rewrites /setup to /index.html
- No API route or SQLite database deployed to Vercel
- No credentials or secret values in Vercel environment or build files

Do NOT deploy until a separate VPS TLS origin is verified, Vercel project identity is human approved and the product naming gate is satisfied. Source code name Spot Guard is provisional, not a locked public brand.

The VPS backend needs explicit CORS_ALLOWED_ORIGINS for the exact Vercel HTTPS hostname; no wildcard. The G2 phone runtime needs a separate exact HTTPS backend whitelist. Local Vercel build tests do not prove the hosted UI or G2 connectivity.