import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { createApiServer } from '../src/server.js';
import { Auth0AuthenticationError } from '../src/auth0.js';

test('legacy connection claim is restricted to the exact Auth0 subject and restores companion access', async () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key) });
  const legacy = store.createConnection({
    apiKey: 'BINANCE_LEGACY_TESTNET_KEY_123456',
    apiSecret: 'BINANCE_LEGACY_TESTNET_SECRET_123456',
    account: { uid: 'legacy-001', permissions: ['SPOT'], canTrade: true },
  });
  const subjects = new Map([
    ['Bearer token-owner', 'google-oauth2|verified-owner'],
    ['Bearer token-other', 'auth0|other-user'],
  ]);
  const authenticator = {
    async authenticateAuthorizationHeader(header) {
      const providerSubject = subjects.get(header);
      if (!providerSubject) throw new Auth0AuthenticationError('AUTH0_TOKEN_INVALID');
      return { provider: 'auth0', providerSubject };
    },
  };
  const config = {
    nodeEnv: 'development',
    auth0Enabled: true,
    legacyOwnerClaimSubject: 'google-oauth2|verified-owner',
    allowedOrigins: new Set(),
    requestBodyLimitBytes: 16 * 1024,
    pairingTtlSeconds: 300,
    setupTokenTtlSeconds: 900,
    sessionTtlSeconds: 3600,
    trustProxy: false,
  };
  const server = createApiServer({ config, store, authenticator, binance: {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const otherMe = await fetch(base + '/api/v1/me', {
      headers: { Authorization: 'Bearer token-other' },
    });
    assert.equal(otherMe.status, 200);
    assert.equal((await otherMe.json()).legacyConnectionClaimAllowed, false);

    const denied = await fetch(base + '/api/v1/connections/binance/testnet/claim-legacy', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-other' },
    });
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).error, 'LEGACY_CONNECTION_CLAIM_NOT_AUTHORIZED');
    assert.equal(store.getIdentityConnectionState(store.resolveOrCreateUserIdentity({
      provider: 'auth0',
      providerSubject: 'auth0|other-user',
    }).userId).unclaimedActiveConnectionCount, 1);

    const ownerMe = await fetch(base + '/api/v1/me', {
      headers: { Authorization: 'Bearer token-owner' },
    });
    assert.equal(ownerMe.status, 200);
    assert.equal((await ownerMe.json()).legacyConnectionClaimAllowed, true);

    const claim = await fetch(base + '/api/v1/connections/binance/testnet/claim-legacy', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-owner' },
    });
    assert.equal(claim.status, 200);
    const claimed = await claim.json();
    assert.equal(claimed.status, 'CLAIMED');
    assert.ok(claimed.setupToken);
    assert.ok(Date.parse(claimed.setupTokenExpiresAt) > Date.now());
    assert.equal(store.getSetupConnection(claimed.setupToken).ownerUserId !== null, true);
    assert.equal(store.getConnectionSummary(legacy.connectionId).status, 'ACTIVE');

    const management = await fetch(base + '/api/v1/companion/session', {
      method: 'POST',
      headers: {
        Origin: base,
        Authorization: 'Bearer ' + claimed.setupToken,
      },
    });
    assert.equal(management.status, 201);
    assert.match(management.headers.get('set-cookie'), /HttpOnly/);
    const session = await management.json();
    const settings = await fetch(base + '/api/v1/companion/settings', {
      headers: { Origin: base, Authorization: 'Bearer ' + session.accessToken },
    });
    assert.equal(settings.status, 200);
    assert.equal((await settings.json()).selectedSymbol, 'BTCUSDT');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    vault.destroy();
    db.close();
    key.fill(0);
  }
});

test('Auth0 bearer identity owns Binance connections and reconnecting one user leaves another user active', async () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key) });
  const authenticator = {
    async authenticateAuthorizationHeader(header) {
      if (header === 'Bearer token-alice') return { provider: 'auth0', providerSubject: 'auth0|alice' };
      if (header === 'Bearer token-bob') return { provider: 'auth0', providerSubject: 'google-oauth2|bob' };
      throw new Auth0AuthenticationError('AUTH0_TOKEN_INVALID');
    },
  };
  let uid = 0;
  const binance = {
    async verifyConnection() {
      uid += 1;
      return { uid: String(uid), permissions: ['SPOT'], canTrade: true, tradePermissionVerified: true };
    },
  };
  const config = {
    nodeEnv: 'development',
    auth0Enabled: true,
    allowedOrigins: new Set(),
    requestBodyLimitBytes: 16 * 1024,
    pairingTtlSeconds: 300,
    setupTokenTtlSeconds: 900,
    sessionTtlSeconds: 3600,
    trustProxy: false,
  };
  const server = createApiServer({ config, store, binance, authenticator });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const payload = (suffix) => JSON.stringify({
    apiKey: 'BINANCE_TESTNET_KEY_' + suffix + '_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_' + suffix + '_123456',
    acknowledgeNonExecutingTradeCheck: true,
  });
  try {
    const denied = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload('NOAUTH'),
    });
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).error, 'AUTH0_TOKEN_INVALID');

    const aliceMe = await fetch(base + '/api/v1/me', { headers: { Authorization: 'Bearer token-alice' } });
    assert.equal(aliceMe.status, 200);
    const aliceUserId = (await aliceMe.json()).userId;

    for (const [token, suffix] of [['token-alice','ALICE1'], ['token-bob','BOB1'], ['token-alice','ALICE2']]) {
      const response = await fetch(base + '/api/v1/connections/binance/testnet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: payload(suffix),
      });
      assert.equal(response.status, 201);
    }
    const rows = db.prepare("SELECT owner_user_id,status FROM exchange_connections ORDER BY connected_at").all();
    assert.equal(rows.filter((row) => row.status === 'ACTIVE').length, 2);
    assert.equal(rows.filter((row) => row.owner_user_id === aliceUserId && row.status === 'ACTIVE').length, 1);
    assert.equal(rows.filter((row) => row.owner_user_id === aliceUserId && row.status === 'REVOKED').length, 1);
    assert.equal(db.prepare("SELECT COUNT(DISTINCT owner_user_id) AS count FROM exchange_connections WHERE status='ACTIVE'").get().count, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    vault.destroy();
    key.fill(0);
  }
});
