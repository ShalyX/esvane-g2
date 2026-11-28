import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionContextService } from '../src/session-context.js';

const session = { connectionId: 'connection-test-123', sessionId: 'session-test', scopes: ['session:read'] };
const symbolInfo = { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' };

function fixtures() {
  return {
    account: {
      balances: [
        { asset: 'BTC', free: '0.01230000', locked: '0.00010000' },
        { asset: 'USDT', free: '120.50000000', locked: '10.00000000' },
        { asset: 'DOGE', free: '0.00000000', locked: '0.00000000' },
        { asset: '456', free: '10000.00000000', locked: '0.00000000' },
        { asset: '\u6d4b\u8bd5\u5e01', free: '10000.00000000', locked: '0.00000000' },
        { asset: '1INCH', free: '2.00000000', locked: '0.00000000' },
      ],
    },
    orders: [{
      orderId: 44, symbol: 'ETHUSDT', side: 'BUY', type: 'LIMIT',
      price: '2000.00000000', origQty: '0.50000000', executedQty: '0.10000000',
      status: 'NEW', time: 1_800_000_000_000, updateTime: 1_800_000_001_000,
    }],
    fills: [{
      id: 88, orderId: 44, symbol: 'BTCUSDT', isBuyer: true,
      price: '50000.10000000', qty: '0.00100000', quoteQty: '50.00010000',
      commission: '0.00000100', commissionAsset: 'BTC', time: 1_800_000_000_000,
    }],
    ticker: { lastPrice: '50000.10000000', priceChangePercent: '-1.25000000', closeTime: 1_800_000_000_000 },
    book: { bidPrice: '50000.00000000', bidQty: '0.50000000', askPrice: '50000.10000000', askQty: '0.40000000' },
    klines: [[1_800_000_000_000, '49900', '50100', '49800', '50000.10000000', '1', 1_800_000_059_999]],
    depth: { bids: [['50000.00000000', '0.50000000']], asks: [['50000.10000000', '0.40000000']] },
  };
}

function createService({ clock = () => 1_800_000_000_000, fail = new Set() } = {}) {
  const data = fixtures();
  const calls = Object.fromEntries(['symbol','account','orders','fills','ticker','book','klines','depth'].map((key) => [key, 0]));
  const key = Buffer.from('TESTNET_API_KEY_1234567890');
  const secret = Buffer.from('testnet-secret-buffer');
  const binance = {
    async getSymbolInfo(symbol) { calls.symbol += 1; if (fail.has('symbol')) throw Object.assign(new Error(), { code: 'BINANCE_UNAVAILABLE' }); return { ...symbolInfo, symbol }; },
    async getSpotAccount(apiKey, apiSecret) { calls.account += 1; assert.ok(apiKey.length); assert.ok(apiSecret.length); if (fail.has('account')) throw Object.assign(new Error(), { code: 'BINANCE_NETWORK_UNAVAILABLE' }); return data.account; },
    async getOpenOrders(apiKey, apiSecret) { calls.orders += 1; assert.ok(apiKey.length); assert.ok(apiSecret.length); if (fail.has('orders')) throw Object.assign(new Error(), { code: 'BINANCE_RATE_LIMITED' }); return data.orders; },
    async getMyTrades(symbol, apiKey, apiSecret, limit) { calls.fills += 1; assert.equal(symbol, 'BTCUSDT'); assert.equal(limit, 20); assert.ok(apiKey.length); assert.ok(apiSecret.length); if (fail.has('fills')) throw Object.assign(new Error(), { code: 'BINANCE_NETWORK_UNAVAILABLE' }); return data.fills; },
    async getTicker24hr(symbol) { calls.ticker += 1; assert.equal(symbol, 'BTCUSDT'); if (fail.has('ticker')) throw Object.assign(new Error(), { code: 'BINANCE_UNAVAILABLE' }); return data.ticker; },
    async getBookTicker(symbol) { calls.book += 1; assert.equal(symbol, 'BTCUSDT'); if (fail.has('book')) throw Object.assign(new Error(), { code: 'BINANCE_UNAVAILABLE' }); return data.book; },
    async getKlines(symbol) { calls.klines += 1; assert.equal(symbol, 'BTCUSDT'); if (fail.has('klines')) throw Object.assign(new Error(), { code: 'BINANCE_UNAVAILABLE' }); return data.klines; },
    async getDepth(symbol) { calls.depth += 1; assert.equal(symbol, 'BTCUSDT'); if (fail.has('depth')) throw Object.assign(new Error(), { code: 'BINANCE_UNAVAILABLE' }); return data.depth; },
  };
  let credentialReads = 0;
  const store = {
    getConnectionCredentials(connectionId) {
      credentialReads += 1;
      assert.equal(connectionId, session.connectionId);
      return { connectionId, apiKey: key, apiSecret: secret };
    },
  };
  const service = new SessionContextService({ binance, store, clock });
  return { service, calls, data, key, secret, getCredentialReads: () => credentialReads };
}

test('session context normalizes Spot market, balances, account-wide orders and selected-pair fills', async () => {
  const { service, calls, key, secret, getCredentialReads } = createService();
  const result = await service.getContext({ session, symbol: 'BTCUSDT' });

  assert.equal(result.environment, 'SPOT_TESTNET');
  assert.equal(result.symbol, 'BTCUSDT');
  assert.equal(result.baseAsset, 'BTC');
  assert.equal(result.quoteAsset, 'USDT');
  assert.equal(result.market.lastPrice, '50000.10000000');
  assert.equal(result.market.change24hPercent, '-1.25000000');
  assert.equal(result.market.bid.price, '50000.00000000');
  assert.equal(result.market.ask.price, '50000.10000000');
  assert.equal(result.market.spread, '0.1');
  assert.equal(result.market.spreadPercent, '0.000199');
  assert.equal(result.market.sparkline.length, 1);
  assert.equal(result.market.depth.bids.length, 1);
  assert.deepEqual(result.account.base, { asset: 'BTC', free: '0.01230000', locked: '0.00010000' });
  assert.deepEqual(result.account.quote, { asset: 'USDT', free: '120.50000000', locked: '10.00000000' });
  assert.equal(result.account.balances.length, 5);
  assert.equal(result.account.balances.find((item) => item.asset === 'BTC').displayAsset, 'BTC');
  assert.equal(result.account.balances.find((item) => item.asset === '1INCH').displayAsset, '1INCH');
  assert.equal(result.account.balances.find((item) => item.asset === '456').displayAsset, 'UNKNOWN ASSET');
  assert.equal(result.account.balances.find((item) => item.asset === '\u6d4b\u8bd5\u5e01').displayAsset, 'UNKNOWN ASSET');
  assert.equal(result.account.balances.find((item) => item.asset === '456').asset, '456', 'raw identifier remains available to internal logic');
  assert.equal(result.activity.openOrderCount, 1);
  assert.equal(result.activity.openOrders[0].symbol, 'ETHUSDT', 'open orders are account-wide');
  assert.equal(result.activity.recentFills[0].side, 'BUY');
  assert.equal(result.pnl.status, 'UNAVAILABLE');
  assert.equal(result.pnl.reason, 'BASIS_INCOMPLETE');
  assert.equal(result.freshness.market.status, 'LIVE');
  assert.equal(result.freshness.account.status, 'LIVE');
  assert.equal(result.freshness.activity.status, 'LIVE');
  assert.deepEqual(calls, { symbol: 1, account: 1, orders: 1, fills: 1, ticker: 1, book: 1, klines: 1, depth: 1 });
  assert.equal(getCredentialReads(), 1);
  assert.ok(key.every((byte) => byte === 0), 'decrypted API key buffer must be zeroized');
  assert.ok(secret.every((byte) => byte === 0), 'decrypted API secret buffer must be zeroized');
});

test('context uses independent in-memory freshness windows and coalesces repeated reads', async () => {
  let now = 1_800_000_000_000;
  const { service, calls } = createService({ clock: () => now });
  await Promise.all([
    service.getContext({ session, symbol: 'BTCUSDT' }),
    service.getContext({ session, symbol: 'BTCUSDT' }),
  ]);
  assert.deepEqual(calls, { symbol: 1, account: 1, orders: 1, fills: 1, ticker: 1, book: 1, klines: 1, depth: 1 });

  now += 6_000;
  await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(calls.ticker, 2);
  assert.equal(calls.book, 2);
  assert.equal(calls.klines, 1);
  assert.equal(calls.depth, 1);
  assert.equal(calls.account, 1);
  assert.equal(calls.fills, 1);
  assert.equal(calls.orders, 1);

  now += 5_000;
  await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(calls.klines, 2);
  assert.equal(calls.depth, 2);
  assert.equal(calls.account, 1);

  now += 5_000;
  await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(calls.account, 2);
  assert.equal(calls.fills, 2);
  assert.equal(calls.orders, 1);

  now += 15_000;
  await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(calls.orders, 2);
});

test('partial provider failures remain explicit and never become fabricated zero values', async () => {
  const { service } = createService({ fail: new Set(['ticker', 'account', 'orders']) });
  const result = await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(result.market.lastPrice, null);
  assert.equal(result.market.components.ticker.status, 'OFFLINE');
  assert.equal(result.market.components.book.status, 'LIVE');
  assert.equal(result.freshness.market.status, 'PARTIAL');
  assert.equal(result.account.base, null);
  assert.equal(result.account.balances, null);
  assert.equal(result.freshness.account.status, 'OFFLINE');
  assert.equal(result.activity.openOrders, null);
  assert.equal(result.errors.account, 'BINANCE_NETWORK_UNAVAILABLE');
  assert.equal(result.errors.activity.openOrders, 'BINANCE_RATE_LIMITED');
});

test('trade data invalidation leaves market data warm and an older in-flight read cannot repopulate it', async () => {
  const { service, calls } = createService();
  await service.getContext({ session, symbol: 'BTCUSDT' });
  service.invalidateTradingData(session.connectionId);
  await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.deepEqual(calls, { symbol: 1, account: 2, orders: 2, fills: 2, ticker: 1, book: 1, klines: 1, depth: 1 });

  const key = session.connectionId + ':BTCUSDT:fills';
  service.invalidateTradingData(session.connectionId);
  const earlier = Promise.withResolvers();
  const pending = service.loadResource(key, 5000, () => earlier.promise);
  service.invalidateTradingData(session.connectionId);
  await service.loadResource(key, 5000, async () => 'after trade');
  earlier.resolve('before trade');
  await pending;
  const cached = await service.loadResource(key, 5000, async () => assert.fail('should use newer cached value'));
  assert.equal(cached.value, 'after trade');
});

test('each Spot data resource degrades independently without fabricating values or leaking credentials', async (t) => {
  const cases = [
    {
      name: 'ticker',
      check(result) {
        assert.equal(result.market.lastPrice, null);
        assert.equal(result.market.components.ticker.status, 'OFFLINE');
        assert.equal(result.market.components.book.status, 'LIVE');
        assert.equal(result.freshness.market.status, 'PARTIAL');
        assert.equal(result.errors.market.ticker, 'BINANCE_UNAVAILABLE');
      },
    },
    {
      name: 'book',
      check(result) {
        assert.equal(result.market.bid, null);
        assert.equal(result.market.ask, null);
        assert.equal(result.market.spread, null);
        assert.equal(result.market.components.book.status, 'OFFLINE');
        assert.equal(result.freshness.market.status, 'PARTIAL');
        assert.equal(result.errors.market.book, 'BINANCE_UNAVAILABLE');
      },
    },
    {
      name: 'klines',
      check(result) {
        assert.equal(result.market.sparkline, null);
        assert.equal(result.market.components.sparkline.status, 'OFFLINE');
        assert.equal(result.freshness.market.status, 'PARTIAL');
        assert.equal(result.errors.market.sparkline, 'BINANCE_UNAVAILABLE');
      },
    },
    {
      name: 'depth',
      check(result) {
        assert.equal(result.market.depth, null);
        assert.equal(result.market.components.depth.status, 'OFFLINE');
        assert.equal(result.freshness.market.status, 'PARTIAL');
        assert.equal(result.errors.market.depth, 'BINANCE_UNAVAILABLE');
      },
    },
    {
      name: 'account',
      check(result) {
        assert.equal(result.account.base, null);
        assert.equal(result.account.quote, null);
        assert.equal(result.account.balances, null);
        assert.equal(result.freshness.account.status, 'OFFLINE');
        assert.equal(result.errors.account, 'BINANCE_NETWORK_UNAVAILABLE');
      },
    },
    {
      name: 'orders',
      check(result) {
        assert.equal(result.activity.openOrders, null);
        assert.ok(Array.isArray(result.activity.recentFills));
        assert.equal(result.freshness.activity.status, 'PARTIAL');
        assert.equal(result.errors.activity.openOrders, 'BINANCE_RATE_LIMITED');
      },
    },
    {
      name: 'fills',
      check(result) {
        assert.equal(result.activity.recentFills, null);
        assert.ok(Array.isArray(result.activity.openOrders));
        assert.equal(result.freshness.activity.status, 'PARTIAL');
        assert.equal(result.errors.activity.fills, 'BINANCE_NETWORK_UNAVAILABLE');
      },
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const { service, key, secret, getCredentialReads } = createService({
        fail: new Set([scenario.name]),
      });
      const result = await service.getContext({ session, symbol: 'BTCUSDT' });
      scenario.check(result);
      assert.equal(getCredentialReads(), 1, 'private resource reads share one credential retrieval');
      assert.ok(key.every((byte) => byte === 0), 'API key buffer must be zeroized after partial failure');
      assert.ok(secret.every((byte) => byte === 0), 'API secret buffer must be zeroized after partial failure');
    });
  }
});

test('all provider resources offline remain explicit and never become zero-valued account or market data', async () => {
  const { service, key, secret } = createService({
    fail: new Set(['ticker', 'book', 'klines', 'depth', 'account', 'orders', 'fills']),
  });
  const result = await service.getContext({ session, symbol: 'BTCUSDT' });

  assert.equal(result.freshness.market.status, 'OFFLINE');
  assert.equal(result.freshness.account.status, 'OFFLINE');
  assert.equal(result.freshness.activity.status, 'OFFLINE');
  assert.equal(result.market.lastPrice, null);
  assert.equal(result.market.bid, null);
  assert.equal(result.market.ask, null);
  assert.equal(result.market.sparkline, null);
  assert.equal(result.market.depth, null);
  assert.equal(result.account.base, null);
  assert.equal(result.account.quote, null);
  assert.equal(result.account.balances, null);
  assert.equal(result.activity.openOrders, null);
  assert.equal(result.activity.recentFills, null);
  assert.ok(key.every((byte) => byte === 0));
  assert.ok(secret.every((byte) => byte === 0));
});

test('missing encrypted connection credentials disable only private account and activity resources', async () => {
  const { service, calls } = createService();
  service.store.getConnectionCredentials = () => null;
  const result = await service.getContext({ session, symbol: 'BTCUSDT' });

  assert.equal(result.market.lastPrice, '50000.10000000');
  assert.equal(result.freshness.market.status, 'LIVE');
  assert.equal(result.account.base, null);
  assert.equal(result.account.balances, null);
  assert.equal(result.activity.openOrders, null);
  assert.equal(result.activity.recentFills, null);
  assert.equal(result.freshness.account.status, 'OFFLINE');
  assert.equal(result.freshness.activity.status, 'OFFLINE');
  assert.equal(result.errors.account, 'SESSION_CONNECTION_UNAVAILABLE');
  assert.equal(result.errors.activity.openOrders, 'SESSION_CONNECTION_UNAVAILABLE');
  assert.equal(result.errors.activity.fills, 'SESSION_CONNECTION_UNAVAILABLE');
  assert.equal(calls.account, 0);
  assert.equal(calls.orders, 0);
  assert.equal(calls.fills, 0);
});

test('malformed provider decimals fail closed for only the affected resources', async () => {
  const { service, key, secret } = createService();
  service.binance.getTicker24hr = async () => ({
    lastPrice: 'NaN', priceChangePercent: '1.25', closeTime: 1_800_000_000_000,
  });
  service.binance.getSpotAccount = async () => ({
    balances: [{ asset: 'BTC', free: '1e-8', locked: '0' }],
  });

  const result = await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(result.market.lastPrice, null);
  assert.equal(result.market.components.ticker.status, 'OFFLINE');
  assert.equal(result.errors.market.ticker, 'BINANCE_INVALID_RESPONSE');
  assert.equal(result.account.base, null);
  assert.equal(result.freshness.account.status, 'OFFLINE');
  assert.equal(result.errors.account, 'BINANCE_INVALID_RESPONSE');
  assert.equal(result.market.components.book.status, 'LIVE');
  assert.equal(result.market.components.sparkline.status, 'LIVE');
  assert.ok(key.every((byte) => byte === 0));
  assert.ok(secret.every((byte) => byte === 0));
});

test('failed refresh retains only a prior normalized value and marks it stale', async () => {
  let now = 1_800_000_000_000;
  const { service } = createService({ clock: () => now });
  const first = await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(first.market.lastPrice, '50000.10000000');

  now += 6_000;
  const original = service.binance.getTicker24hr;
  service.binance.getTicker24hr = async () => { throw Object.assign(new Error(), { code: 'BINANCE_UNAVAILABLE' }); };
  const second = await service.getContext({ session, symbol: 'BTCUSDT' });
  assert.equal(second.market.lastPrice, '50000.10000000');
  assert.equal(second.market.components.ticker.status, 'STALE');
  assert.equal(second.freshness.market.status, 'STALE');
  assert.equal(second.errors.market.ticker, 'BINANCE_UNAVAILABLE');
  service.binance.getTicker24hr = original;
});

test('session context rejects missing read scope and malformed symbols before provider calls', async () => {
  const { service, calls } = createService();
  await assert.rejects(service.getContext({ session: { ...session, scopes: [] }, symbol: 'BTCUSDT' }), (error) =>
    error.code === 'SESSION_SCOPE_REQUIRED');
  await assert.rejects(service.getContext({ session, symbol: 'BTC/USDT' }), (error) =>
    error.code === 'BINANCE_SYMBOL_INVALID');
  assert.equal(calls.symbol, 0);
});
