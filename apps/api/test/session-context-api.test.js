import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { createApiServer } from '../src/server.js';

async function withContextServer(run) {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key) });
  let capturedCredentials = null;
  const getCredentials = store.getConnectionCredentials.bind(store);
  store.getConnectionCredentials = (connectionId) => {
    capturedCredentials = getCredentials(connectionId);
    return capturedCredentials;
  };
  const calls = { symbol: 0, account: 0, orders: 0, fills: 0, ticker: 0, book: 0, klines: 0, depth: 0 };
  const binance = {
    async verifyConnection() {
      return { uid: '87654321', permissions: ['SPOT'], canTrade: true, tradePermissionVerified: true };
    },
    async getSymbolInfo(symbol) {
      calls.symbol += 1;
      return { symbol, status: 'TRADING', baseAsset: symbol === 'ETHUSDT' ? 'ETH' : 'BTC', quoteAsset: 'USDT' };
    },
    async getSpotAccount(apiKey, apiSecret) {
      calls.account += 1;
      assert.equal(apiKey.toString('utf8'), 'BINANCE_TESTNET_KEY_123456');
      assert.equal(apiSecret.toString('utf8'), 'BINANCE_TESTNET_SECRET_123456');
      return { balances: [
        { asset: 'BTC', free: '0.01', locked: '0.001' },
        { asset: 'ETH', free: '0.25', locked: '0.00' },
        { asset: 'USDT', free: '100.00', locked: '0.00' },
      ] };
    },
    async getOpenOrders(apiKey, apiSecret) {
      calls.orders += 1;
      assert.ok(apiKey.length && apiSecret.length);
      return [{ orderId: 7, symbol: 'ETHUSDT', side: 'SELL', type: 'LIMIT', price: '3000.00',
        origQty: '0.5', executedQty: '0.1', status: 'PARTIALLY_FILLED', time: 1_800_000_000_000 }];
    },
    async getMyTrades(symbol, apiKey, apiSecret, limit) {
      calls.fills += 1;
      assert.match(symbol, /^(BTC|ETH)USDT$/);
      assert.equal(limit, 20);
      assert.ok(apiKey.length && apiSecret.length);
      return [{ id: 9, orderId: 7, symbol, isBuyer: true, price: '50000.00', qty: '0.001',
        quoteQty: '50.00', commission: '0.000001', commissionAsset: 'BTC', time: 1_800_000_000_000 }];
    },
    async getTicker24hr(symbol) {
      calls.ticker += 1;
      return { symbol, lastPrice: '50000.10', priceChangePercent: '1.25', closeTime: 1_800_000_000_000 };
    },
    async getBookTicker(symbol) {
      calls.book += 1;
      return { symbol, bidPrice: '50000.00', bidQty: '0.5', askPrice: '50000.10', askQty: '0.4' };
    },
    async getKlines() {
      calls.klines += 1;
      return [[1_800_000_000_000, '49900', '50100', '49800', '50000.10', '1', 1_800_000_059_999]];
    },
    async getDepth() {
      calls.depth += 1;
      return { bids: [['50000.00', '0.5']], asks: [['50000.10', '0.4']] };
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
  };
  const server = createApiServer({ config, store, binance });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    await run({ base, store, db, vault, calls, getCapturedCredentials: () => capturedCredentials });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    vault.destroy();
    key.fill(0);
  }
}

async function createPairedSession(base) {
  const connectResponse = await fetch(base + '/api/v1/connections/binance/testnet', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apiKey: 'BINANCE_TESTNET_KEY_123456',
      apiSecret: 'BINANCE_TESTNET_SECRET_123456',
      acknowledgeNonExecutingTradeCheck: true,
    }),
  });
  assert.equal(connectResponse.status, 201);
  const connected = await connectResponse.json();

  const challengeResponse = await fetch(base + '/api/v1/pairing/challenges', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceLabel: 'G2 Context Test' }),
  });
  assert.equal(challengeResponse.status, 201);
  const challenge = await challengeResponse.json();

  const approved = await fetch(base + '/api/v1/pairing/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + connected.setupToken },
    body: JSON.stringify({ pairingCode: challenge.pairingCode }),
  });
  assert.equal(approved.status, 200);

  const polled = await fetch(base + '/api/v1/pairing/challenges/' + challenge.challengeId, {
    headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
  });
  assert.equal(polled.status, 200);
  const paired = await polled.json();
  assert.equal(paired.status, 'PAIRED');
  await fetch(base + '/api/v1/pairing/challenges/' + challenge.challengeId + '/ack', {
    method: 'POST',
    headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
  });
  return { setupToken: connected.setupToken, sessionToken: paired.sessionToken };
}

test('session context endpoint is authenticated, read-only and never returns decrypted credentials', async () => {
  await withContextServer(async ({ base, store, calls, getCapturedCredentials }) => {
    const unauthenticated = await fetch(base + '/api/v1/session/context?symbol=BTCUSDT');
    assert.equal(unauthenticated.status, 401);
    assert.equal(calls.symbol, 0);

    const { sessionToken } = await createPairedSession(base);
    const deviceSession = store.getSession(sessionToken);
    const alert = store.createPriceAlert(deviceSession.connectionId, {
      symbol: 'BTCUSDT', direction: 'ABOVE', targetPrice: '75000.00000000',
    });
    assert.ok(alert);
    const defaultPair = await fetch(base + '/api/v1/session/context', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    assert.equal(defaultPair.status, 200);
    const defaultPayload = await defaultPair.json();
    assert.equal(defaultPayload.symbol, 'BTCUSDT');
    assert.equal(defaultPayload.selectedSymbol, 'BTCUSDT');

    const response = await fetch(base + '/api/v1/session/context?symbol=BTCUSDT', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.environment, 'SPOT_TESTNET');
    assert.equal(payload.market.lastPrice, '50000.10');
    assert.equal(payload.market.spread, '0.1');
    assert.deepEqual(payload.account.base, { asset: 'BTC', free: '0.01', locked: '0.001' });
    assert.equal(payload.activity.openOrders[0].symbol, 'ETHUSDT');
    assert.equal(payload.activity.recentFills[0].side, 'BUY');
    assert.equal(payload.pnl.reason, 'BASIS_INCOMPLETE');
    assert.equal(payload.alerts.status, 'READY');
    assert.equal(payload.alerts.activeCount, 1);
    assert.equal(payload.alerts.rules[0].targetPrice, '75000.00000000');
    const serialized = JSON.stringify(payload);
    assert.ok(!serialized.includes('BINANCE_TESTNET_KEY_123456'));
    assert.ok(!serialized.includes('BINANCE_TESTNET_SECRET_123456'));

    const credentials = getCapturedCredentials();
    const wrongPair = await fetch(base + '/api/v1/session/context?symbol=ETHUSDT', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    assert.equal(wrongPair.status, 409);
    assert.equal((await wrongPair.json()).error, 'SYMBOL_NOT_SELECTED');

    assert.ok(credentials.apiKey.every((byte) => byte === 0));
    assert.ok(credentials.apiSecret.every((byte) => byte === 0));
    assert.deepEqual(calls, { symbol: 1, account: 1, orders: 1, fills: 1, ticker: 1, book: 1, klines: 1, depth: 1 });

    assert.equal(store.revokeSession(sessionToken), true);
    const revoked = await fetch(base + '/api/v1/session/context?symbol=BTCUSDT', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    assert.equal(revoked.status, 401);
  });
});

test('session context endpoint rejects malformed symbols before Binance access', async () => {
  await withContextServer(async ({ base, calls }) => {
    const { sessionToken } = await createPairedSession(base);
    const response = await fetch(base + '/api/v1/session/context?symbol=BTC%2FUSDT', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error, 'BINANCE_SYMBOL_INVALID');
    assert.equal(calls.symbol, 0);
  });
});


test('session context follows the companion-selected pair without widening G2 scopes', async () => {
  await withContextServer(async ({ base, store }) => {
    const { sessionToken } = await createPairedSession(base);
    const deviceSession = store.getSession(sessionToken);
    assert.deepEqual(deviceSession.scopes, ['session:read']);
    const saved = store.saveSelectedSymbol(deviceSession.connectionId, 'ETHUSDT');
    assert.equal(saved.selectedSymbol, 'ETHUSDT');

    const response = await fetch(base + '/api/v1/session/context', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.symbol, 'ETHUSDT');
    assert.equal(payload.selectedSymbol, 'ETHUSDT');
    assert.equal(payload.baseAsset, 'ETH');
    assert.equal(payload.account.base.asset, 'ETH');
    assert.equal(payload.activity.recentFills[0].symbol, 'ETHUSDT');

    const stalePair = await fetch(base + '/api/v1/session/context?symbol=BTCUSDT', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    assert.equal(stalePair.status, 409);
    assert.equal((await stalePair.json()).error, 'SYMBOL_NOT_SELECTED');
  });
});
