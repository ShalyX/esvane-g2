import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const buildFile = path.join(root, 'build.mjs');
function run() {
  const env = { ...process.env }; delete env.COMPANION_API_ORIGIN;
  return spawnSync(process.execPath, [buildFile], { cwd: root, env, encoding: 'utf8' });
}
test('public landing and authenticated companion build without embedding a backend origin', async () => {
  const result = run(); assert.equal(result.status, 0, result.stderr);
  const landing = await readFile(path.join(root,'dist','index.html'),'utf8');
  const companion = await readFile(path.join(root,'dist','setup.html'),'utf8');
  const js = await readFile(path.join(root,'dist','setup.js'),'utf8');
  const shell = await readFile(path.join(root,'dist','app-shell.js'),'utf8');
  assert.ok(landing.includes('Your trading world.')); assert.ok(landing.includes('/assets/g2-product.png'));
  assert.ok(landing.includes('href="/demo"')); assert.ok(landing.includes('Explore demo'));
  assert.ok(landing.includes('ILLUSTRATIVE DISPLAY')); assert.ok(companion.includes("connect-src 'self'"));
  assert.ok(companion.includes("form-action 'none'")); assert.ok(companion.includes('src="/app-shell.js"'));
  assert.ok(js.includes('AUTH0_CONFIG')); assert.ok(js.includes('loginWithRedirect')); assert.ok(js.includes('handleRedirectCallback'));
  assert.ok(js.includes('DEMO_MODE')); assert.ok(js.includes('Demo workspace')); assert.ok(js.includes('DEMO_READ_ONLY'));
  assert.ok(js.includes('Even Realities G2 Simulator')); assert.ok(js.includes('Demo signal inbox'));
  assert.ok(js.includes('LEGACY_CONNECTION_CLAIM_REQUIRED')); assert.ok(js.includes('fetch(apiUrl(path),'));
  assert.ok(js.includes('credentials: "same-origin"')); assert.ok(js.includes('/api/v1/companion/session/refresh'));
  assert.ok(js.includes('/api/v1/companion/settings')); assert.ok(js.includes('/api/v1/companion/alerts'));
  assert.ok(!js.includes('innerHTML')); assert.ok(companion.includes('id="settings-panel"'));
  assert.ok(companion.includes('id="alert-form"')); assert.ok(companion.includes('id="trade-settings-form"'));
  assert.ok(companion.includes('id="trade-access-form"')); assert.ok(companion.includes('id="trade-draft-form"'));
  assert.ok(js.includes('/api/v1/companion/trade-settings')); assert.ok(js.includes('/api/v1/companion/trading-access/approve'));
  assert.ok(js.includes('/api/v1/companion/trade-intents/current')); assert.ok(js.includes('/api/v1/companion/trade-intents/'));
  assert.ok(!js.includes('/api/v1/trade-previews/')); assert.ok(!js.includes('caraxes-api.tail5a7dd1.ts.net'));
  assert.ok(!js.includes('owed-monad.tail5a7dd1.ts.net')); assert.ok(!js.includes('APP_ENCRYPTION_KEY'));
  assert.ok(!js.includes('SETUP_ACCESS_KEY=')); assert.ok(!js.includes('X-Setup-Access-Key'));
  assert.ok(!companion.includes('setup-access-key')); assert.ok(!companion.includes('APP_ENCRYPTION_KEY'));
  assert.ok(shell.includes('overview-view')); assert.ok(shell.includes('device-view'));
  assert.ok(shell.includes('sessions-view')); assert.ok(shell.includes('alerts-view')); assert.ok(shell.includes('security-view'));
  assert.ok(existsSync(path.join(root,'dist','assets','g2-product.png')));
});
test('Vercel serves the public landing at root and preserves the companion at /setup', async () => {
  const config = JSON.parse(await readFile(path.join(root,'vercel.json'),'utf8'));
  assert.equal(config.outputDirectory,'dist'); assert.equal(config.buildCommand,'node build.mjs');
  assert.deepEqual(config.rewrites,[
    {source:'/api/v1/:path*',destination:'https://caraxes-api.tail5a7dd1.ts.net/api/v1/:path*'},
    {source:'/setup',destination:'/setup.html'},
    {source:'/demo',destination:'/setup.html'}
  ]);
  assert.ok(!config.rewrites.some(route=>route.source==='/:path*'));
  const apiHeaders=config.headers.find(entry=>entry.source==='/api/v1/:path*'); assert.ok(apiHeaders);
  assert.ok(apiHeaders.headers.some(header=>header.key==='x-vercel-enable-rewrite-caching'&&header.value==='0'));
  assert.ok(!JSON.stringify(config).includes('owed-monad')); assert.ok(!JSON.stringify(config).includes('APP_ENCRYPTION_KEY'));
  assert.ok(!JSON.stringify(config).includes('SETUP_ACCESS_KEY'));
});
