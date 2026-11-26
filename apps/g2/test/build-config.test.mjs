import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const validator = path.join(root, 'scripts', 'validate-build-config.mjs');
const localManifest = path.join(root, 'test', 'fixtures', 'app.local.json');

function run(overrides = {}, manifestPath = path.join(root, 'app.json')) {
  const env = { ...process.env };
  delete env.VITE_API_BASE_URL;
  delete env.VITE_G2_BUILD_TARGET;
  Object.assign(env, overrides);
  return spawnSync(process.execPath, [validator, manifestPath], {
    cwd: root, env, encoding: 'utf8'
  });
}

test('local simulator build requires an explicit loopback origin matching its local manifest fixture', () => {
  const result = run({
    VITE_G2_BUILD_TARGET: 'local',
    VITE_API_BASE_URL: 'http://127.0.0.1:8787'
  }, localManifest);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /G2_MANIFEST_ORIGIN_MATCH=true/);
});

test('hosted build accepts the production API origin and matching production manifest', () => {
  const result = run({
    VITE_G2_BUILD_TARGET: 'hosted',
    VITE_API_BASE_URL: 'https://esvane.vercel.app'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /G2_API_ORIGIN=https:\/\/esvane\.vercel\.app/);
  assert.match(result.stdout, /G2_MANIFEST_ORIGIN_MATCH=true/);
});

test('hosted build rejects missing API origin', () => {
  const result = run({ VITE_G2_BUILD_TARGET: 'hosted' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /VITE_API_BASE_URL is required/);
});

test('hosted build rejects localhost and plain HTTP', () => {
  const local = run({
    VITE_G2_BUILD_TARGET: 'hosted',
    VITE_API_BASE_URL: 'http://127.0.0.1:8787'
  });
  assert.notEqual(local.status, 0);
  assert.match(local.stderr, /non-loopback HTTPS/);

  const insecure = run({
    VITE_G2_BUILD_TARGET: 'hosted',
    VITE_API_BASE_URL: 'http://api.example.invalid'
  });
  assert.notEqual(insecure.status, 0);
  assert.match(insecure.stderr, /non-loopback HTTPS/);
});

test('hosted build rejects an origin that does not match the G2 manifest', () => {
  const result = run({
    VITE_G2_BUILD_TARGET: 'hosted',
    VITE_API_BASE_URL: 'https://companion.example.invalid'
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /network whitelist must contain exactly/);
});
