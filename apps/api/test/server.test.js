import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { createApiServer } from '../src/server.js';

async function withServer(run, overrides = {}) {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key) });
  let verifyCalls = 0;
  const binance = {
    async verifyConnection(apiKey, apiSecret) {
      verifyCalls += 1;
      assert.equal(apiKey.toString('utf8'), 'BINANCE_TESTNET_KEY_123456');
      assert.equal(apiSecret.toString('utf8'), 'BINANCE_TESTNET_SECRET_123456');
      return { uid: '87654321', permissions: ['SPOT'], canTrade: true, tradePermissionVerified: true };
    },
  };
  const config = {
    nodeEnv: 'development',
    allowedOrigins: new Set(['http://127.0.0.1:5173']),
    requestBodyLimitBytes: 16 * 1024,
    pairingTtlSeconds: 300,
    setupTokenTtlSeconds: 900,
    sessionTtlSeconds: 3600,
    trustProxy: false,
    ...overrides,
  };
  const server = createApiServer({ config, store, binance });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const base = 'http://127.0.0.1:' + address.port;

  try {
    await run({ base, store, db, vault, server, getVerifyCalls: () => verifyCalls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    vault.destroy();
    key.fill(0);
  }
}

test('phone connect and G2 pairing never return Binance credentials to the G2 client', async () => {
  await withServer(async ({ base, store, db, getVerifyCalls }) => {
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);

    const page = await fetch(base + '/setup');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    // The authenticated companion's canonical static build is hosted on Vercel.
    // The API may retain a small local setup fallback, so this test asserts only
    // secure serving headers; the companion's own build suite validates its assets.
    const setupHtml = await page.text();
    assert.ok(setupHtml.length > 100);
    assert.doesNotMatch(setupHtml, /BINANCE_TESTNET_SECRET_123456/);

    const connect = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'BINANCE_TESTNET_KEY_123456',
        apiSecret: 'BINANCE_TESTNET_SECRET_123456',
        acknowledgeNonExecutingTradeCheck: true,
      }),
    });
    assert.equal(connect.status, 201);
    const connected = await connect.json();
    const connectedJson = JSON.stringify(connected);
    assert.equal(connected.g2ClientReceivesApiSecret, false);
    assert.equal(connected.withdrawalAccessRequested, false);
    assert.equal(connected.nonExecutingTradeCheckPerformed, true);
    assert.equal(connected.exchangeOrderPlaced, false);
    assert.ok(!connectedJson.includes('BINANCE_TESTNET_KEY_123456'));
    assert.ok(!connectedJson.includes('BINANCE_TESTNET_SECRET_123456'));
    assert.equal(getVerifyCalls(), 1);

    const challengeResponse = await fetch(base + '/api/v1/pairing/challenges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceLabel: 'Even Realities G2' }),
    });
    assert.equal(challengeResponse.status, 201);
    const challenge = await challengeResponse.json();

    const approvalResponse = await fetch(base + '/api/v1/pairing/approve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + connected.setupToken,
      },
      body: JSON.stringify({ pairingCode: challenge.pairingCode }),
    });
    assert.equal(approvalResponse.status, 200);

    const pollResponse = await fetch(base + '/api/v1/pairing/challenges/' + challenge.challengeId, {
      headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
    });
    assert.equal(pollResponse.status, 200);
    const paired = await pollResponse.json();
    assert.equal(paired.status, 'PAIRED');
    assert.ok(paired.sessionToken);
    const pairedJson = JSON.stringify(paired);
    assert.ok(!pairedJson.includes('BINANCE_TESTNET_KEY_123456'));
    assert.ok(!pairedJson.includes('BINANCE_TESTNET_SECRET_123456'));

    const sessionResponse = await fetch(base + '/api/v1/session', {
      headers: { Authorization: 'Bearer ' + paired.sessionToken },
    });
    assert.equal(sessionResponse.status, 200);
    const session = await sessionResponse.json();
    assert.equal(session.account.environment, 'SPOT_TESTNET');
    assert.deepEqual(session.session.scopes, ['session:read']);
    assert.ok(!JSON.stringify(session).includes('BINANCE_TESTNET_SECRET_123456'));

    const ack = await fetch(base + '/api/v1/pairing/challenges/' + challenge.challengeId + '/ack', {
      method: 'POST',
      headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
    });
    assert.equal(ack.status, 200);
    const afterAck = await store.pollPairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken });
    assert.equal(afterAck.sessionToken, null);

    const revoke = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + connected.setupToken },
    });
    assert.equal(revoke.status, 200);
    const afterRevoke = await fetch(base + '/api/v1/session', {
      headers: { Authorization: 'Bearer ' + paired.sessionToken },
    });
    assert.equal(afterRevoke.status, 401);

    const row = db.prepare('SELECT api_key_ciphertext, api_secret_ciphertext FROM exchange_connections').get();
    assert.equal(row.api_key_ciphertext, '');
    assert.equal(row.api_secret_ciphertext, '');
  });
});

test('connection refuses to verify unless the user acknowledges the non-executing permission probe', async () => {
  await withServer(async ({ base, getVerifyCalls }) => {
    const response = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'BINANCE_TESTNET_KEY_123456',
        apiSecret: 'BINANCE_TESTNET_SECRET_123456',
      }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'NON_EXECUTING_TRADE_CHECK_ACK_REQUIRED');
    assert.equal(getVerifyCalls(), 0);
  });
});

test('disallowed browser origins are rejected', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(base + '/api/v1/pairing/challenges', {
      method: 'POST',
      headers: { Origin: 'https://attacker.invalid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceLabel: 'Unknown' }),
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'ORIGIN_NOT_ALLOWED');
  });
});

test('production API routes reject plain HTTP even when no exchange credential is present', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(base + '/api/v1/pairing/challenges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceLabel: 'G2' }),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'HTTPS_REQUIRED');
  }, { nodeEnv: 'production' });
});

test('hosted account connection requires an independent setup access key over HTTPS', async () => {
  const setupAccessKey = 'independent-hosted-setup-access-key-0123456789';
  await withServer(async ({ base, getVerifyCalls }) => {
    const payload = {
      apiKey: 'BINANCE_TESTNET_KEY_123456',
      apiSecret: 'BINANCE_TESTNET_SECRET_123456',
      acknowledgeNonExecutingTradeCheck: true,
    };
    const denied = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify(payload),
    });
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).error, 'SETUP_ACCESS_DENIED');
    assert.equal(getVerifyCalls(), 0);

    const allowed = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        'X-Setup-Access-Key': setupAccessKey,
      },
      body: JSON.stringify(payload),
    });
    assert.equal(allowed.status, 201);
    assert.equal(getVerifyCalls(), 1);
  }, { nodeEnv: 'production', trustProxy: true, setupAccessKey });
});

test('production companion setup is not served over direct plain HTTP', async () => {
  await withServer(async ({ base }) => {
    const page = await fetch(base + '/setup');
    assert.equal(page.status, 400);
    assert.equal((await page.json()).error, 'HTTPS_REQUIRED');
  }, { nodeEnv: 'production' });
});
test('production CORS ignores forged Host + forwarded https headers', async () => {
  await withServer(async ({ base }) => {
    const forged = await fetch(base + '/health', {
      headers: {
        Origin: 'https://attacker.invalid',
        Host: 'attacker.invalid',
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(forged.status, 403);
    assert.equal((await forged.json()).error, 'ORIGIN_NOT_ALLOWED');
    const allowedCompanion = await fetch(base + '/health', {
      headers: {
        Origin: 'https://private-spotguard.example.test',
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(allowedCompanion.status, 200);
    assert.equal(allowedCompanion.headers.get('access-control-allow-origin'),
      'https://private-spotguard.example.test');
    const permittedG2 = await fetch(base + '/health', {
      headers: { Origin: 'https://evenhub.example.test' },
    });
    assert.equal(permittedG2.status, 200);
  }, { nodeEnv: 'production', trustProxy: true,
    publicOrigin: 'https://private-spotguard.example.test',
    allowedOrigins: new Set(['https://evenhub.example.test']) });
});
test('Vercel companion preflight includes setup access key for explicit HTTPS origin only', async () => {
  const companionOrigin = 'https://companion.example.invalid';
  await withServer(async ({ base }) => {
    const preflight = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'OPTIONS',
      headers: {
        Origin: companionOrigin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,x-setup-access-key',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), companionOrigin);
    assert.match(preflight.headers.get('access-control-allow-headers'), /X-Setup-Access-Key/);
    const rejected = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://forged.example.invalid',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.get('access-control-allow-origin'), null);
  }, {
    nodeEnv: 'production',
    trustProxy: true,
    publicOrigin: 'https://api.example.invalid',
    allowedOrigins: new Set([companionOrigin]),
  });
});