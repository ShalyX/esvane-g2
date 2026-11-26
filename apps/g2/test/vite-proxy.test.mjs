import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const root = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')));
const configUrl = pathToFileURL(path.join(root, 'vite.config.js')).href;

function loadConfig(overrides = {}) {
  const env = { ...process.env };
  delete env.ESVANE_DEV_PROXY_QA_FIXTURE;
  delete env.ESVANE_DEV_PROXY_PRODUCTION_API;
  Object.assign(env, overrides);
  const source = "import config from " + JSON.stringify(configUrl) +
    "; console.log(JSON.stringify({host:config.server.host,target:config.server.proxy?.['/api']?.target || null}));";
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: root, env, encoding: 'utf8',
  });
}

test('QA fixture proxy is pinned to loopback and keeps Vite loopback-only', () => {
  const result = loadConfig({ ESVANE_DEV_PROXY_QA_FIXTURE: '1' });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout.trim());
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.target, 'http://127.0.0.1:8788');
});

test('production API proxy remains the explicit alternate development mode', () => {
  const result = loadConfig({ ESVANE_DEV_PROXY_PRODUCTION_API: '1' });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout.trim());
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.target, 'https://esvane.vercel.app');
});

test('QA fixture and production proxy modes cannot be enabled together', () => {
  const result = loadConfig({
    ESVANE_DEV_PROXY_QA_FIXTURE: '1',
    ESVANE_DEV_PROXY_PRODUCTION_API: '1',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Choose exactly one Esvane development API proxy mode/);
});
