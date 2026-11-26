import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { TradeExecutionStore } from '../src/trade-store.js';

function setup() {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  let now = Date.parse('2026-11-26T10:00:00.000Z');
  const clock = () => now;
  const pairingPepper = derivePairingPepper(key);
  const store = new SpotGuardStore({ db, vault, pairingPepper, clock });
  const trade = new TradeExecutionStore({ db, vault, pairingPepper, clock });
  const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|trade-owner' });
  const connected = store.createOwnedConnection({
    ownerUserId: owner.userId,
    apiKey: 'BINANCE_TESTNET_KEY_TRADE_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_TRADE_123456',
    account: { uid: 'trade-owner', permissions: ['SPOT'], canTrade: true },
  });
  const pairing = store.createPairingChallenge({ deviceLabel: 'Even Realities G2' });
  assert.equal(store.approvePairing({ setupToken: connected.setupToken, pairingCode: pairing.pairingCode }).ok, true);
  const paired = store.pollPairing({ challengeId: pairing.challengeId, pollToken: pairing.pollToken });
  assert.equal(paired.status, 'PAIRED');
  const g2Session = store.getSession(paired.sessionToken);
  const companionCreated = store.createCompanionSession(connected.setupToken);
  const companion = store.getCompanionSession(companionCreated.accessToken);
  return {
    key, vault, db, store, trade, owner, connected, pairing, paired, g2Session,
    companionCreated, companion, advance: (ms) => { now += ms; },
    close: () => { db.close(); vault.destroy(); key.fill(0); },
  };
}

function grantTradeAccess(ctx) {
  const challenge = ctx.trade.createTradeCapabilityChallenge(ctx.g2Session);
  assert.ok(challenge);
  const approved = ctx.trade.approveTradeCapability(ctx.companion, challenge.pairingCode);
  assert.equal(approved.ok, true);
  const delivered = ctx.trade.pollTradeCapabilityChallenge({
    challengeId: challenge.challengeId,
    pollToken: challenge.pollToken,
  });
  assert.equal(delivered.status, 'APPROVED');
  assert.ok(delivered.capabilityToken);
  assert.equal(ctx.trade.acknowledgeTradeCapabilityChallenge({
    challengeId: challenge.challengeId,
    pollToken: challenge.pollToken,
  }), true);
  const capability = ctx.trade.getTradeCapability(delivered.capabilityToken);
  return { challenge, approved, delivered, capability };
}

test('separate trade capability is explicitly approved by the owner and delivered once to its G2', () => {
  const ctx = setup();
  const result = grantTradeAccess(ctx);
  assert.equal(result.capability.ownerUserId, ctx.owner.userId);
  assert.equal(result.capability.connectionId, ctx.connected.connectionId);
  assert.equal(result.capability.pairedDeviceId, ctx.g2Session.pairedDeviceId);
  assert.deepEqual(result.capability.scopes, ['trade:preview', 'trade:confirm', 'trade:cancel', 'trade:read']);
  assert.deepEqual(ctx.g2Session.scopes, ['session:read']);
  assert.equal(ctx.store.getSession(ctx.paired.sessionToken).scopes.length, 1);

  const stored = ctx.db.prepare('SELECT token_hash FROM device_trade_capabilities WHERE id = ?')
    .get(result.capability.capabilityId);
  assert.notEqual(stored.token_hash, result.delivered.capabilityToken);
  const afterAck = ctx.trade.pollTradeCapabilityChallenge({
    challengeId: result.challenge.challengeId,
    pollToken: result.challenge.pollToken,
  });
  assert.equal(afterAck.status, 'DELIVERED');
  assert.equal(afterAck.capabilityToken, undefined);
  ctx.close();
});

test('another Auth0 owner cannot approve a G2 trade-access challenge', () => {
  const ctx = setup();
  const challenge = ctx.trade.createTradeCapabilityChallenge(ctx.g2Session);
  const other = ctx.store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|other-owner' });
  const otherConnection = ctx.store.createOwnedConnection({
    ownerUserId: other.userId,
    apiKey: 'BINANCE_TESTNET_KEY_OTHER_123456',
    apiSecret: 'BINANCE_TESTNET_SECRET_OTHER_123456',
    account: { uid: 'other', permissions: ['SPOT'], canTrade: true },
  });
  const otherCompanion = ctx.store.createCompanionSession(otherConnection.setupToken);
  const otherSession = ctx.store.getCompanionSession(otherCompanion.accessToken);
  assert.equal(ctx.trade.approveTradeCapability(otherSession, challenge.pairingCode).reason, 'TRADE_CAPABILITY_CODE_INVALID');
  assert.equal(ctx.trade.pollTradeCapabilityChallenge({
    challengeId: challenge.challengeId,
    pollToken: challenge.pollToken,
  }).status, 'PENDING');
  ctx.close();
});

test('trade capability challenge expires and a revoked device cannot retain trade access', () => {
  const ctx = setup();
  const challenge = ctx.trade.createTradeCapabilityChallenge(ctx.g2Session, { ttlSeconds: 5 });
  ctx.advance(6000);
  assert.equal(ctx.trade.approveTradeCapability(ctx.companion, challenge.pairingCode).reason, 'TRADE_CAPABILITY_CODE_EXPIRED');
  assert.equal(ctx.trade.pollTradeCapabilityChallenge({
    challengeId: challenge.challengeId,
    pollToken: challenge.pollToken,
  }).status, 'EXPIRED');

  const granted = grantTradeAccess(ctx);
  assert.equal(ctx.trade.revokeDeviceTradeCapability(ctx.companion, ctx.g2Session.pairedDeviceId), true);
  assert.equal(ctx.trade.getTradeCapability(granted.delivered.capabilityToken), null);
  assert.equal(ctx.trade.listPairedDevices(ctx.companion)[0].tradeEnabled, false);
  ctx.close();
});

test('trade settings require user-supplied caps and bind notional to the market quote asset', () => {
  const ctx = setup();
  assert.equal(ctx.trade.getTradeSettings(ctx.owner.userId, ctx.connected.connectionId, 'BTCUSDT'), null);
  assert.equal(ctx.trade.saveTradeSettings(ctx.owner.userId, ctx.connected.connectionId, {
    symbol: 'BTCUSDT', quoteAsset: 'USDT', maxSpreadBps: 20, maxOrderNotional: '75.00',
  }).maxOrderNotional, '75.00');
  assert.equal(ctx.trade.saveTradeSettings(ctx.owner.userId, ctx.connected.connectionId, {
    symbol: 'BTCUSDT', quoteAsset: 'USDT', maxSpreadBps: 0, maxOrderNotional: '75.00',
  }), null);
  ctx.close();
});

test('immutable preview consumes one G2 confirmation and idempotency prevents duplicate orders', () => {
  const ctx = setup();
  const granted = grantTradeAccess(ctx);
  const capability = granted.capability;
  ctx.trade.saveTradeSettings(ctx.owner.userId, ctx.connected.connectionId, {
    symbol: 'BTCUSDT', quoteAsset: 'USDT', maxSpreadBps: 20, maxOrderNotional: '75.00',
  });
  const draft = ctx.trade.createTradeIntent(ctx.companion, {
    symbol: 'BTCUSDT', side: 'BUY', price: '50000.00', quantity: '0.00100',
  });
  assert.ok(draft.intentId);
  const current = ctx.trade.getCurrentTradeIntent(capability);
  assert.equal(current.intentId, draft.intentId);
  assert.equal(current.pairedDeviceId, capability.pairedDeviceId);

  const preview = ctx.trade.createTradePreview(capability, draft.intentId, {
    canonicalOrder: {
      symbol: 'BTCUSDT', side: 'BUY', orderType: 'LIMIT', timeInForce: 'GTC',
      price: '50000.00', quantity: '0.00100',
    },
    marketSnapshot: { bidPrice: '49999.00', askPrice: '50001.00', quoteAsOf: '2026-11-26T10:00:00.000Z' },
    accountSnapshot: { balanceAsset: 'USDT', freeBalance: '1000.00' },
    exchangeInfoHash: 'exchange-info-hash',
    riskSnapshot: { notional: '50', spreadBps: 1, maxSpreadBps: 20, maxOrderNotional: '75.00' },
  });
  assert.equal(preview.ok, true);
  assert.equal(ctx.trade.getTradePreview(capability, preview.previewId).status, 'AWAITING_G2_CONFIRMATION');

  const idempotencyKey = 'g2-confirmation-key-0001';
  const submitted = ctx.trade.beginOrderSubmission(capability, {
    previewId: preview.previewId,
    confirmationToken: preview.confirmationToken,
    idempotencyKey,
  });
  assert.equal(submitted.ok, true);
  assert.equal(submitted.order.status, 'SUBMITTING');
  assert.match(submitted.order.clientOrderId, /^ESV[A-Fa-f0-9]{32}$/);

  const duplicate = ctx.trade.beginOrderSubmission(capability, {
    previewId: preview.previewId,
    confirmationToken: preview.confirmationToken,
    idempotencyKey,
  });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.order.orderId, submitted.order.orderId);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS count FROM exchange_orders').get().count, 1);

  const providerOrder = ctx.trade.updateOrderFromProvider(submitted.order.orderId, {
    orderId: 12345, status: 'NEW', executedQty: '0', cummulativeQuoteQty: '0',
  });
  assert.equal(providerOrder.status, 'NEW');
  assert.equal(providerOrder.providerOrderId, '12345');
  assert.equal(ctx.trade.getOwnedOrder(capability, submitted.order.orderId).status, 'NEW');
  ctx.close();
});

test('session and connection revocation invalidate the separate device trade capability', () => {
  const ctx = setup();
  const granted = grantTradeAccess(ctx);
  assert.ok(ctx.trade.getTradeCapability(granted.delivered.capabilityToken));
  assert.equal(ctx.store.revokeSession(ctx.paired.sessionToken), true);
  assert.equal(ctx.trade.getTradeCapability(granted.delivered.capabilityToken), null);
  ctx.close();
});

test('editing a user-authored draft invalidates its previous G2 preview', () => {
  const ctx = setup();
  const granted = grantTradeAccess(ctx);
  const capability = granted.capability;
  const draft = ctx.trade.createTradeIntent(ctx.companion, {
    symbol: 'BTCUSDT', side: 'BUY', price: '50000.00', quantity: '0.00100',
  });
  ctx.trade.getCurrentTradeIntent(capability);
  const preview = ctx.trade.createTradePreview(capability, draft.intentId, {
    canonicalOrder: {
      symbol: 'BTCUSDT', side: 'BUY', orderType: 'LIMIT', timeInForce: 'GTC',
      price: '50000.00', quantity: '0.00100',
    },
    marketSnapshot: { bidPrice: '49999.00', askPrice: '50001.00' },
    accountSnapshot: { balanceAsset: 'USDT', freeBalance: '1000.00' },
    exchangeInfoHash: 'exchange-info-hash',
    riskSnapshot: { notional: '50', spreadBps: 1, maxSpreadBps: 20, maxOrderNotional: '75.00' },
  });
  assert.equal(preview.ok, true);

  const updated = ctx.trade.updateTradeIntent(ctx.companion, draft.intentId, {
    symbol: 'BTCUSDT', side: 'BUY', price: '50100.00', quantity: '0.00100',
  });
  assert.equal(updated.status, 'DRAFT');
  assert.equal(updated.price, '50100.00');
  assert.equal(ctx.trade.getTradePreview(capability, preview.previewId).status, 'INVALIDATED');
  assert.equal(ctx.trade.getCurrentTradeIntent(capability).price, '50100.00');
  ctx.close();
});
