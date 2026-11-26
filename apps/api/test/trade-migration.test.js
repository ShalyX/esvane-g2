import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { applyTradeExecutionMigration } from '../src/migrations/002_trade_execution.js';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';

test('trade schema migration is idempotent and backfills only explicitly owned G2 sessions', () => {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  try {
    const store = new SpotGuardStore({
      db, vault, pairingPepper: derivePairingPepper(key),
      clock: () => Date.parse('2026-11-26T10:00:00.000Z'),
    });
    const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|migration-owner' });
    const connected = store.createOwnedConnection({
      ownerUserId: owner.userId,
      apiKey: 'BINANCE_TESTNET_MIGRATION_KEY_123',
      apiSecret: 'BINANCE_TESTNET_MIGRATION_SECRET_123',
      account: { uid: 'migration-owner', permissions: ['SPOT'], canTrade: true },
    });
    const pairing = store.createPairingChallenge({ deviceLabel: 'Even Realities G2' });
    assert.equal(store.approvePairing({ setupToken: connected.setupToken, pairingCode: pairing.pairingCode }).ok, true);
    const paired = store.pollPairing({ challengeId: pairing.challengeId, pollToken: pairing.pollToken });
    assert.equal(paired.status, 'PAIRED');
    const session = store.getSession(paired.sessionToken);
    assert.ok(session.pairedDeviceId);

    db.prepare('DELETE FROM paired_devices WHERE device_session_id = ?').run(session.sessionId);
    db.prepare('DELETE FROM schema_migrations WHERE version = 3').run();
    applyTradeExecutionMigration(db, () => Date.parse('2026-11-26T10:01:00.000Z'));
    applyTradeExecutionMigration(db, () => Date.parse('2026-11-26T10:02:00.000Z'));

    const devices = db.prepare('SELECT owner_user_id, device_session_id, label, trade_enabled FROM paired_devices').all();
    assert.equal(devices.length, 1);
    assert.equal(devices[0].owner_user_id, owner.userId);
    assert.equal(devices[0].device_session_id, session.sessionId);
    assert.equal(devices[0].label, 'Even Realities G2');
    assert.equal(devices[0].trade_enabled, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 3').get().count, 1);
    for (const table of [
      'trade_settings', 'trade_capability_challenges', 'trade_intents',
      'trade_previews', 'exchange_orders', 'trade_audit_events',
    ]) {
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table));
    }
  } finally {
    db.close();
    vault.destroy();
    key.fill(0);
  }
});
