import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';

test('production configuration requires encryption and hosted setup keys', () => {
  const encryptionKey = randomBytes(32).toString('base64');
  const setupAccessKey = randomBytes(32).toString('base64');
  const config = loadConfig({
    NODE_ENV: 'production',
    APP_ENCRYPTION_KEY: encryptionKey,
    SETUP_ACCESS_KEY: setupAccessKey,
    PUBLIC_ORIGIN: 'https://spotguard.example.test',
  });
  assert.equal(config.encryptionKey.length, 32);
  assert.equal(config.setupAccessKey, setupAccessKey);
  assert.throws(() => loadConfig({ NODE_ENV: 'production', SETUP_ACCESS_KEY: setupAccessKey }));
  assert.throws(() => loadConfig({ NODE_ENV: 'production', APP_ENCRYPTION_KEY: encryptionKey }));
});

test('development config can use loopback-only setup without hosted access key', () => {
  const config = loadConfig({
    NODE_ENV: 'development',
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.setupAccessKey, null);
});

test('production requires explicit HTTPS origin and rejects insecure CORS origins', () => {
  const env = {
    NODE_ENV: 'production',
    APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    SETUP_ACCESS_KEY: randomBytes(32).toString('base64'),
  };
  assert.throws(() => loadConfig(env), /PUBLIC_ORIGIN/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_ORIGIN: 'http://spotguard.example.test' }), /PUBLIC_ORIGIN/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_ORIGIN: 'https://spotguard.example.test/path' }), /PUBLIC_ORIGIN/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_ORIGIN: 'https://spotguard.example.test',
    CORS_ALLOWED_ORIGINS: '*' }), /CORS_ALLOWED_ORIGINS/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_ORIGIN: 'https://spotguard.example.test',
    CORS_ALLOWED_ORIGINS: 'http://another.test' }), /CORS_ALLOWED_ORIGINS/);
  const config = loadConfig({ ...env, PUBLIC_ORIGIN: 'https://spotguard.example.test',
    CORS_ALLOWED_ORIGINS: 'https://evenhub.example.test' });
  assert.equal(config.publicOrigin, 'https://spotguard.example.test');
  assert.deepEqual([...config.allowedOrigins], ['https://evenhub.example.test']);
});

test('Auth0 configuration requires a domain and audience pair and can replace the hosted setup key', () => {
  const encryptionKey = randomBytes(32).toString('base64');
  const config = loadConfig({
    NODE_ENV: 'production',
    APP_ENCRYPTION_KEY: encryptionKey,
    AUTH0_DOMAIN: 'esvane.us.auth0.com',
    AUTH0_AUDIENCE: 'https://api.esvane.app',
    PUBLIC_ORIGIN: 'https://esvane.example.test',
    CORS_ALLOWED_ORIGINS: 'https://esvane.example.test',
  });
  assert.equal(config.auth0Enabled, true);
  assert.equal(config.auth0IssuerBaseUrl, 'https://esvane.us.auth0.com/');
  assert.equal(config.auth0Audience, 'https://api.esvane.app');
  assert.equal(config.setupAccessKey, null);
  assert.throws(() => loadConfig({
    NODE_ENV: 'development',
    APP_ENCRYPTION_KEY: encryptionKey,
    AUTH0_DOMAIN: 'esvane.us.auth0.com',
  }), /configured together/);
  assert.throws(() => loadConfig({
    NODE_ENV: 'development',
    APP_ENCRYPTION_KEY: encryptionKey,
    AUTH0_DOMAIN: 'https://esvane.us.auth0.com',
    AUTH0_AUDIENCE: 'https://api.esvane.app',
  }), /AUTH0_DOMAIN/);
});
