import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { createApiServer } from '../src/server.js';

const ORIGIN = 'https://companion.example.test';

async function withServer(run) {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  const store = new SpotGuardStore({ db, vault, pairingPepper: derivePairingPepper(key) });
  const binance = {
    async verifyConnection() {
      return { uid: '87654321', permissions: ['SPOT'], canTrade: true, tradePermissionVerified: true };
    },
    async getSymbolInfo(symbol) {
      const pairs = {
        BTCUSDT: { symbol, status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' },
        ETHUSDT: { symbol, status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT' },
      };
      if (!pairs[symbol]) throw Object.assign(new Error(), { code: 'BINANCE_SYMBOL_NOT_TRADING', status: 422 });
      return pairs[symbol];
    },
    async getTicker24hr() {
      return { lastPrice: '50000.10000000', priceChangePercent: '1.250', closeTime: 1_800_000_000_000 };
    },
    async getBookTicker() {
      return { bidPrice: '50000.00000000', bidQty: '0.5', askPrice: '50000.10000000', askQty: '0.4' };
    },
    async getKlines() {
      return [[1_800_000_000_000, '49900', '50100', '49800', '50000.10000000', '1', 1_800_000_059_999]];
    },
    async getDepth() {
      return { bids: [['50000.00000000', '0.5']], asks: [['50000.10000000', '0.4']] };
    },
    async getSpotAccount() {
      return { balances: [
        { asset: 'BTC', free: '0.01230000', locked: '0.00010000' },
        { asset: 'USDT', free: '120.50000000', locked: '10.00000000' },
      ] };
    },
    async getOpenOrders() {
      return [{ orderId: 44, symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT',
        price: '49000.00000000', origQty: '0.00100000', executedQty: '0.00000000',
        status: 'NEW', time: 1_800_000_000_000, updateTime: 1_800_000_000_000 }];
    },
    async getMyTrades(symbol) {
      return [{ id: 88, orderId: 44, symbol, isBuyer: true, price: '50000.10000000',
        qty: '0.00100000', quoteQty: '50.00010000', commission: '0.00000100',
        commissionAsset: 'BTC', time: 1_800_000_000_000 }];
    },
  };
  const config = {
    nodeEnv: 'development',
    allowedOrigins: new Set([ORIGIN]),
    publicOrigin: null,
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
    await run({ base, store, db });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    vault.destroy();
    key.fill(0);
  }
}

async function connect(base) {
  const response = await fetch(base + '/api/v1/connections/binance/testnet', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apiKey: 'BINANCE_TESTNET_KEY_123456',
      apiSecret: 'BINANCE_TESTNET_SECRET_123456',
      acknowledgeNonExecutingTradeCheck: true,
    }),
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function createManagementSession(base, setupToken) {
  return fetch(base + '/api/v1/companion/session', {
    method: 'POST',
    headers: { Origin: ORIGIN, Authorization: 'Bearer ' + setupToken },
  });
}

function cookiePair(response) {
  const value = response.headers.get('set-cookie');
  assert.ok(value);
  return value.split(';')[0];
}

test('companion session uses a rotated HttpOnly refresh cookie and separate settings scopes', async () => {
  await withServer(async ({ base, store }) => {
    const connected = await connect(base);
    const createdResponse = await createManagementSession(base, connected.setupToken);
    assert.equal(createdResponse.status, 201);
    const cookie = cookiePair(createdResponse);
    const cookieHeader = createdResponse.headers.get('set-cookie');
    assert.match(cookieHeader, /HttpOnly/);
    assert.match(cookieHeader, /Secure/);
    assert.match(cookieHeader, /SameSite=Strict/);
    assert.match(cookieHeader, /Path=\/api\/v1\/companion\/session/);
    const created = await createdResponse.json();
    assert.deepEqual(created.scopes, ['companion:settings:read', 'companion:settings:write']);
    assert.equal(created.refreshTokenInHttpOnlyCookie, true);
    assert.equal(Object.hasOwn(created, 'refreshToken'), false);

    let accessToken = created.accessToken;
    const readSettings = await fetch(base + '/api/v1/companion/settings', {
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + accessToken },
    });
    assert.equal(readSettings.status, 200);
    let settings = await readSettings.json();
    assert.equal(settings.selectedSymbol, 'BTCUSDT');
    assert.deepEqual(settings.alerts, []);

    const updateSettings = await fetch(base + '/api/v1/companion/settings', {
      method: 'PUT',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedSymbol: 'ETHUSDT' }),
    });
    assert.equal(updateSettings.status, 200);
    settings = await updateSettings.json();
    assert.equal(settings.selectedSymbol, 'ETHUSDT');

    const createAlert = await fetch(base + '/api/v1/companion/alerts', {
      method: 'POST',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'ABOVE', targetPrice: '3000.00000000' }),
    });
    assert.equal(createAlert.status, 201);
    const createdAlert = (await createAlert.json()).alert;
    assert.equal(createdAlert.symbol, 'ETHUSDT');
    assert.equal(createdAlert.enabled, true);

    const invalidAlert = await fetch(base + '/api/v1/companion/alerts', {
      method: 'POST',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'BELOW', targetPrice: '-1' }),
    });
    assert.equal(invalidAlert.status, 400);

    const overPrecisionAlert = await fetch(base + '/api/v1/companion/alerts', {
      method: 'POST',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'ABOVE', targetPrice: '1.' + '0'.repeat(19) }),
    });
    assert.equal(overPrecisionAlert.status, 400);

    const disableAlert = await fetch(base + '/api/v1/companion/alerts/' + createdAlert.alertId + '/enabled', {
      method: 'POST',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableAlert.status, 200);
    assert.equal((await disableAlert.json()).alert.enabled, false);

    const rotatedResponse = await fetch(base + '/api/v1/companion/session/refresh', {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: cookie },
    });
    assert.equal(rotatedResponse.status, 200);
    const rotatedCookie = cookiePair(rotatedResponse);
    const rotated = await rotatedResponse.json();
    assert.notEqual(rotated.accessToken, accessToken);
    accessToken = rotated.accessToken;
    assert.ok(store.getCompanionSession(accessToken));

    const replay = await fetch(base + '/api/v1/companion/session/refresh', {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: cookie },
    });
    assert.equal(replay.status, 401);
    assert.match(replay.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal(store.getCompanionSession(accessToken), null);

    const staleAccess = await fetch(base + '/api/v1/companion/settings', {
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + accessToken },
    });
    assert.equal(staleAccess.status, 401);
    assert.ok(rotatedCookie);
  });
});

test('companion read-only context returns actual Spot Testnet account, market and activity data', async () => {
  await withServer(async ({ base }) => {
    const connected = await connect(base);
    const createdResponse = await createManagementSession(base, connected.setupToken);
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();
    const headers = { Origin: ORIGIN, Authorization: 'Bearer ' + created.accessToken };

    const missing = await fetch(base + '/api/v1/companion/session/context', { headers: { Origin: ORIGIN } });
    assert.equal(missing.status, 401);

    const response = await fetch(base + '/api/v1/companion/session/context', { headers });
    assert.equal(response.status, 200);
    const context = await response.json();
    assert.equal(context.environment, 'SPOT_TESTNET');
    assert.equal(context.selectedSymbol, 'BTCUSDT');
    assert.equal(context.market.lastPrice, '50000.10000000');
    assert.equal(context.account.base.free, '0.01230000');
    assert.equal(context.account.quote.free, '120.50000000');
    assert.equal(context.activity.openOrderCount, 1);
    assert.equal(context.activity.openOrders[0].status, 'NEW');
    assert.equal(context.activity.recentFills[0].price, '50000.10000000');
    assert.equal(context.pnl.status, 'UNAVAILABLE');

    const wrongSymbol = await fetch(base + '/api/v1/companion/session/context?symbol=ETHUSDT', { headers });
    assert.equal(wrongSymbol.status, 409);
    assert.equal((await wrongSymbol.json()).error, 'SYMBOL_NOT_SELECTED');
  });
});

test('connection revoke through companion management invalidates G2 and companion sessions', async () => {
  await withServer(async ({ base, store }) => {
    const connected = await connect(base);
    const createdResponse = await createManagementSession(base, connected.setupToken);
    assert.equal(createdResponse.status, 201);
    const cookie = cookiePair(createdResponse);
    const created = await createdResponse.json();

    const revoked = await fetch(base + '/api/v1/connections/binance/testnet', {
      method: 'DELETE',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + created.accessToken, Cookie: cookie },
    });
    assert.equal(revoked.status, 200);
    assert.match(revoked.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal(store.getCompanionSession(created.accessToken), null);
    assert.equal(store.getCompanionSettings(connected.connectionId), null);
    assert.equal(store.getConnectionSummary(connected.connectionId).status, 'REVOKED');
  });
});

test('companion management routes reject missing or untrusted browser origins', async () => {
  await withServer(async ({ base }) => {
    const connected = await connect(base);
    const missing = await fetch(base + '/api/v1/companion/session', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + connected.setupToken },
    });
    assert.equal(missing.status, 403);
    assert.equal((await missing.json()).error, 'COMPANION_ORIGIN_REQUIRED');

    const forged = await fetch(base + '/api/v1/companion/session', {
      method: 'POST',
      headers: { Origin: 'https://attacker.invalid', Authorization: 'Bearer ' + connected.setupToken },
    });
    assert.equal(forged.status, 403);
  });
});
