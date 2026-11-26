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
  let now = Date.parse('2026-11-25T02:00:00.000Z');
  const store = new SpotGuardStore({
    db, vault, pairingPepper: derivePairingPepper(key), clock: () => now,
  });
  return { store, db, vault, advance: (ms) => { now += ms; } };
}

function connect(store) {
  return store.createConnection({
    apiKey: 'BINANCE_TESTNET_KEY_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_123456',
    account: { uid: '12345678', permissions: ['SPOT'], canTrade: true },
  });
}

test('companion management session has separate scopes and rotates refresh tokens', () => {
  const { store, db, vault } = setupStore();
  const connected = connect(store);
  const created = store.createCompanionSession(connected.setupToken);
  assert.ok(created.accessToken);
  assert.ok(created.refreshToken);
  assert.deepEqual(created.scopes, ['companion:settings:read', 'companion:settings:write']);
  assert.notDeepEqual(created.scopes, ['session:read']);
  assert.equal(store.getCompanionSession(created.accessToken).connectionId, connected.connectionId);

  const rows = db.prepare('SELECT token_hash FROM companion_access_tokens').all();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, created.accessToken);

  const rotated = store.rotateCompanionSession(created.refreshToken);
  assert.equal(rotated.ok, true);
  assert.notEqual(rotated.accessToken, created.accessToken);
  assert.notEqual(rotated.refreshToken, created.refreshToken);
  assert.equal(store.getCompanionSession(rotated.accessToken).sessionId, created.sessionId);

  const replay = store.rotateCompanionSession(created.refreshToken);
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'COMPANION_REFRESH_TOKEN_REUSE');
  assert.equal(store.getCompanionSession(rotated.accessToken), null);
  assert.equal(store.rotateCompanionSession(rotated.refreshToken).reason, 'COMPANION_SESSION_EXPIRED');

  vault.destroy();
  db.close();
});

test('expired short-lived access token can be refreshed without revoking the companion session', () => {
  const { store, db, vault, advance } = setupStore();
  const connected = connect(store);
  const created = store.createCompanionSession(connected.setupToken);
  advance(10 * 60 * 1000 + 1);
  assert.equal(store.getCompanionSession(created.accessToken), null);
  const rotated = store.rotateCompanionSession(created.refreshToken);
  assert.equal(rotated.ok, true);
  assert.ok(store.getCompanionSession(rotated.accessToken));
  vault.destroy();
  db.close();
});

test('companion refresh expires and setup token cannot be exchanged after expiry', () => {
  const { store, db, vault, advance } = setupStore();
  const connected = connect(store);
  const created = store.createCompanionSession(connected.setupToken);
  advance(30 * 24 * 60 * 60 * 1000 + 1);
  const expired = store.rotateCompanionSession(created.refreshToken);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'COMPANION_SESSION_EXPIRED');
  assert.equal(store.createCompanionSession(connected.setupToken), null);
  vault.destroy();
  db.close();
});

test('selected pair and user-authored alerts persist; pair changes disable old-pair rules', () => {
  const { store, db, vault } = setupStore();
  const connected = connect(store);
  const initial = store.getCompanionSettings(connected.connectionId);
  assert.equal(initial.selectedSymbol, 'BTCUSDT');
  assert.deepEqual(initial.alerts, []);

  const oldRule = store.createPriceAlert(connected.connectionId, {
    symbol: 'BTCUSDT', direction: 'ABOVE', targetPrice: '70000.00000000',
  });
  assert.equal(oldRule.enabled, true);
  assert.equal(store.createPriceAlert(connected.connectionId, {
    symbol: 'BTCUSDT', direction: 'BELOW', targetPrice: '0',
  }), null);
  assert.equal(store.createPriceAlert(connected.connectionId, {
    symbol: 'BTCUSDT', direction: 'BELOW', targetPrice: '1.' + '0'.repeat(19),
  }), null);

  const changed = store.saveSelectedSymbol(connected.connectionId, 'ETHUSDT');
  assert.equal(changed.selectedSymbol, 'ETHUSDT');
  assert.equal(changed.alerts.find((rule) => rule.alertId === oldRule.alertId).enabled, false);
  assert.equal(store.setPriceAlertEnabled(connected.connectionId, oldRule.alertId, true), null);

  const newRule = store.createPriceAlert(connected.connectionId, {
    symbol: 'ETHUSDT', direction: 'BELOW', targetPrice: '2500.50',
  });
  assert.equal(newRule.enabled, true);
  assert.equal(store.getCompanionSettings(connected.connectionId).alerts.length, 2);
  assert.equal(store.setPriceAlertEnabled(connected.connectionId, newRule.alertId, false).enabled, false);
  assert.equal(store.deletePriceAlert(connected.connectionId, oldRule.alertId), true);
  assert.equal(store.getCompanionSettings(connected.connectionId).alerts.length, 1);

  vault.destroy();
  db.close();
});

test('connection revocation revokes companion access and refresh tokens and disables alerts', () => {
  const { store, db, vault } = setupStore();
  const connected = connect(store);
  const management = store.createCompanionSession(connected.setupToken);
  const alert = store.createPriceAlert(connected.connectionId, {
    symbol: 'BTCUSDT', direction: 'ABOVE', targetPrice: '70000',
  });
  assert.ok(alert);
  assert.equal(store.revokeConnectionById(connected.connectionId), true);
  assert.equal(store.getCompanionSession(management.accessToken), null);
  assert.equal(store.getCompanionSettings(connected.connectionId), null);
  assert.equal(store.rotateCompanionSession(management.refreshToken).reason, 'COMPANION_SESSION_EXPIRED');
  const storedAlert = db.prepare('SELECT enabled FROM price_alerts WHERE id = ?').get(alert.alertId);
  assert.equal(storedAlert.enabled, 0);

  vault.destroy();
  db.close();
});
