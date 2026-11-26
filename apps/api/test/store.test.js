import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';

function setupStore() {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  let now = Date.parse('2026-11-22T20:00:00.000Z');
  const store = new SpotGuardStore({
    db,
    vault,
    pairingPepper: derivePairingPepper(key),
    clock: () => now,
  });
  return { store, db, vault, advance: (ms) => { now += ms; } };
}

test('credential storage is encrypted and G2 pairing delivers only a scoped app session', () => {
  const { store, db, vault } = setupStore();
  const apiKey = Buffer.from('BINANCE_TESTNET_KEY_123456');
  const apiSecret = Buffer.from('BINANCE_TESTNET_SECRET_123456');
  const connected = store.createConnection({
    apiKey,
    apiSecret,
    account: { uid: '12345678', permissions: ['SPOT'], canTrade: true },
  });

  const stored = db.prepare('SELECT api_key_ciphertext, api_secret_ciphertext, api_key_nonce, api_secret_nonce FROM exchange_connections WHERE id = ?').get(connected.connectionId);
  assert.ok(!JSON.stringify(stored).includes(apiKey.toString('utf8')));
  assert.ok(!JSON.stringify(stored).includes(apiSecret.toString('utf8')));
  assert.deepEqual(store.getActiveCredentials().apiKey, apiKey);
  assert.deepEqual(store.getActiveCredentials().apiSecret, apiSecret);

  const challenge = store.createPairingChallenge({ deviceLabel: 'Even Realities G2', ttlSeconds: 300 });
  const approved = store.approvePairing({ setupToken: connected.setupToken, pairingCode: challenge.pairingCode });
  assert.equal(approved.ok, true);

  const paired = store.pollPairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken });
  assert.equal(paired.status, 'PAIRED');
  assert.ok(paired.sessionToken);
  assert.notEqual(paired.sessionToken, apiSecret.toString('utf8'));
  assert.equal(paired.account.maskedApiKey, connected.maskedApiKey);

  const session = store.getSession(paired.sessionToken);
  assert.deepEqual(session.scopes, ['session:read']);
  assert.equal(session.account.environment, 'SPOT_TESTNET');

  assert.equal(store.acknowledgePairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken }), true);
  const afterAck = store.pollPairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken });
  assert.equal(afterAck.status, 'PAIRED');
  assert.equal(afterAck.sessionToken, null);

  const sessionRow = db.prepare('SELECT token_hash FROM device_sessions WHERE id = ?').get(session.sessionId);
  assert.notEqual(sessionRow.token_hash, paired.sessionToken);
  assert.equal(store.revokeConnection(connected.setupToken), true);
  assert.equal(store.getSession(paired.sessionToken), null);
  assert.equal(store.getActiveCredentials(), null);

  apiKey.fill(0);
  apiSecret.fill(0);
  vault.destroy();
  db.close();
});

test('pairing code expires and poll token is required', () => {
  const { store, db, vault, advance } = setupStore();
  const connected = store.createConnection({
    apiKey: 'BINANCE_TESTNET_KEY_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_123456',
    account: { uid: null, permissions: ['SPOT'], canTrade: true },
  });
  const challenge = store.createPairingChallenge({ ttlSeconds: 5 });
  assert.equal(store.pollPairing({ challengeId: challenge.challengeId, pollToken: 'wrong-token' }).ok, false);
  advance(6000);
  assert.equal(store.pollPairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken }).status, 'EXPIRED');
  assert.equal(store.approvePairing({ setupToken: connected.setupToken, pairingCode: challenge.pairingCode }).reason, 'PAIRING_CODE_INVALID');
  vault.destroy();
  db.close();
});

test('expired setup token cannot approve a pairing', () => {
  const { store, db, vault, advance } = setupStore();
  const connected = store.createConnection({
    apiKey: 'BINANCE_TESTNET_KEY_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_123456',
    account: { uid: null, permissions: ['SPOT'], canTrade: true },
    setupTokenTtlSeconds: 5,
  });
  const challenge = store.createPairingChallenge();
  advance(6000);
  assert.equal(store.approvePairing({ setupToken: connected.setupToken, pairingCode: challenge.pairingCode }).reason, 'SETUP_SESSION_INVALID');
  vault.destroy();
  db.close();
});

test('unclaimed session delivery expires and revokes its orphaned session', () => {
  const { store, db, vault, advance } = setupStore();
  const connected = store.createConnection({
    apiKey: 'BINANCE_TESTNET_KEY_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_123456',
    account: { uid: null, permissions: ['SPOT'], canTrade: true },
  });
  const challenge = store.createPairingChallenge();
  assert.equal(store.acknowledgePairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken }), false);
  const approved = store.approvePairing({ setupToken: connected.setupToken, pairingCode: challenge.pairingCode });
  assert.equal(approved.ok, true);
  advance(5 * 60 * 1000 + 1);
  const expired = store.pollPairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken });
  assert.equal(expired.status, 'EXPIRED');
  const session = db.prepare('SELECT revoked_at FROM device_sessions').get();
  assert.ok(session.revoked_at);
  vault.destroy();
  db.close();
});


test('Auth0 identities create stable local users and owned connections are isolated per user', () => {
  const { store, db, vault } = setupStore();
  const userA1 = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|alice' });
  const userA2 = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|alice' });
  const userB = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'google-oauth2|bob' });
  assert.equal(userA1.userId, userA2.userId);
  assert.notEqual(userA1.userId, userB.userId);

  const a1 = store.createOwnedConnection({
    ownerUserId: userA1.userId,
    apiKey: 'BINANCE_TESTNET_KEY_A_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_A_123456',
    account: { uid: '111', permissions: ['SPOT'], canTrade: true },
  });
  const b1 = store.createOwnedConnection({
    ownerUserId: userB.userId,
    apiKey: 'BINANCE_TESTNET_KEY_B_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_B_123456',
    account: { uid: '222', permissions: ['SPOT'], canTrade: true },
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM exchange_connections WHERE status='ACTIVE'").get().count, 2);

  const a2 = store.createOwnedConnection({
    ownerUserId: userA1.userId,
    apiKey: 'BINANCE_TESTNET_KEY_A2_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_A2_123456',
    account: { uid: '333', permissions: ['SPOT'], canTrade: true },
  });
  assert.equal(db.prepare('SELECT status FROM exchange_connections WHERE id=?').get(a1.connectionId).status, 'REVOKED');
  assert.equal(db.prepare('SELECT status FROM exchange_connections WHERE id=?').get(b1.connectionId).status, 'ACTIVE');
  assert.equal(db.prepare('SELECT status FROM exchange_connections WHERE id=?').get(a2.connectionId).status, 'ACTIVE');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM exchange_connections WHERE status='ACTIVE'").get().count, 2);
  assert.equal(store.getSetupConnection(a2.setupToken).ownerUserId, userA1.userId);
  assert.equal(store.getSetupConnection(b1.setupToken).ownerUserId, userB.userId);
  vault.destroy();
  db.close();
});


test('legacy active connection can be claimed once by a verified Auth0 owner without losing G2 session linkage', () => {
  const { store, db, vault } = setupStore();
  const legacy = store.createConnection({
    apiKey: Buffer.from('BINANCE_LEGACY_TESTNET_KEY_123456'),
    apiSecret: Buffer.from('BINANCE_LEGACY_TESTNET_SECRET_123456'),
    account: { uid: 'legacy-001', permissions: ['SPOT'], canTrade: true },
  });
  const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|verified-owner' });
  const challenge = store.createPairingChallenge({ deviceLabel: 'Even Realities G2', ttlSeconds: 300 });
  const approved = store.approvePairing({ setupToken: legacy.setupToken, pairingCode: challenge.pairingCode });
  assert.equal(approved.ok, true);
  const paired = store.pollPairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken });
  assert.equal(paired.status, 'PAIRED');
  const before = store.getIdentityConnectionState(owner.userId);
  assert.equal(before.legacyConnectionAvailable, true);
  assert.equal(before.unclaimedActiveConnectionCount, 1);
  const claimed = store.claimLegacyConnection(owner.userId, { setupTokenTtlSeconds: 900 });
  assert.equal(claimed.ok, true);
  assert.ok(claimed.setupToken);
  assert.ok(Date.parse(claimed.setupTokenExpiresAt) > Date.parse(claimed.claimedAt));
  assert.equal(db.prepare('SELECT owner_user_id FROM exchange_connections WHERE id = ?').get(legacy.connectionId).owner_user_id, owner.userId);
  assert.equal(store.getSetupConnection(legacy.setupToken).ownerUserId, owner.userId);
  assert.equal(store.getSetupConnection(claimed.setupToken).ownerUserId, owner.userId);
  const management = store.createCompanionSession(claimed.setupToken);
  assert.ok(management?.accessToken);
  assert.ok(store.getCompanionSession(management.accessToken));
  const g2Session = store.getSession(paired.sessionToken);
  assert.equal(g2Session.ownerUserId, owner.userId);
  assert.ok(g2Session.pairedDeviceId);
  const pairedDevice = db.prepare('SELECT owner_user_id, device_session_id, trade_enabled FROM paired_devices WHERE id = ?').get(g2Session.pairedDeviceId);
  assert.equal(pairedDevice.owner_user_id, owner.userId);
  assert.equal(pairedDevice.device_session_id, g2Session.sessionId);
  assert.equal(pairedDevice.trade_enabled, 0);
  const after = store.getIdentityConnectionState(owner.userId);
  assert.equal(after.hasOwnedActiveConnection, true);
  assert.equal(after.unclaimedActiveConnectionCount, 0);
  assert.equal(store.claimLegacyConnection(owner.userId).ok, false);
  vault.destroy();
  db.close();
});
