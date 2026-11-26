import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  BinanceGatewayError,
  BinanceSpotTestnetClient,
} from '../src/binance.js';

const API_KEY = 'TESTNET_API_KEY_1234567890';
const API_SECRET = 'testnet-secret-never-return-this';
const NOW = 1_800_000_000_000;

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function signature(query, secret = API_SECRET) {
  return createHmac('sha256', secret).update(query).digest('hex');
}

test('read-only context adapter calls only approved Spot Testnet endpoints and signs private reads', async () => {
  const calls = [];
  const client = new BinanceSpotTestnetClient({
    clock: () => NOW,
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      calls.push({ url, init });
      if (url.pathname.endsWith('/account')) return response({ balances: [] });
      if (url.pathname.endsWith('/openOrders')) return response([]);
      if (url.pathname.endsWith('/myTrades')) return response([]);
      if (url.pathname.endsWith('/exchangeInfo')) {
        return response({ symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' }] });
      }
      if (url.pathname.endsWith('/ticker/24hr')) return response({ symbol: 'BTCUSDT', lastPrice: '50000.10', priceChangePercent: '1.25' });
      if (url.pathname.endsWith('/ticker/bookTicker')) return response({ symbol: 'BTCUSDT', bidPrice: '50000.00', askPrice: '50000.10' });
      if (url.pathname.endsWith('/klines')) return response([[NOW - 60_000, '49900', '50100', '49800', '50000', '1', NOW]]);
      if (url.pathname.endsWith('/depth')) return response({ lastUpdateId: 1, bids: [['50000.00', '0.5']], asks: [['50000.10', '0.4']] });
      return response({ code: -1 }, 404);
    },
  });

  const key = Buffer.from(API_KEY);
  const secret = Buffer.from(API_SECRET);
  const [account, orders, fills, symbol, ticker, book, klines, depth] = await Promise.all([
    client.getSpotAccount(key, secret),
    client.getOpenOrders(key, secret),
    client.getMyTrades('BTCUSDT', key, secret, 20),
    client.getSymbolInfo('BTCUSDT'),
    client.getTicker24hr('BTCUSDT'),
    client.getBookTicker('BTCUSDT'),
    client.getKlines('BTCUSDT'),
    client.getDepth('BTCUSDT'),
  ]);

  assert.deepEqual(account, { balances: [] });
  assert.deepEqual(orders, []);
  assert.deepEqual(fills, []);
  assert.equal(symbol.baseAsset, 'BTC');
  assert.equal(symbol.quoteAsset, 'USDT');
  assert.equal(ticker.lastPrice, '50000.10');
  assert.equal(book.bidPrice, '50000.00');
  assert.equal(klines.length, 1);
  assert.equal(depth.bids[0][0], '50000.00');

  const expectedPaths = [
    '/api/v3/account',
    '/api/v3/openOrders',
    '/api/v3/myTrades',
    '/api/v3/exchangeInfo',
    '/api/v3/ticker/24hr',
    '/api/v3/ticker/bookTicker',
    '/api/v3/klines',
    '/api/v3/depth',
  ];
  assert.deepEqual(calls.map(({ url }) => url.pathname).sort(), expectedPaths.sort());

  for (const { url, init } of calls) {
    assert.equal(url.origin, 'https://testnet.binance.vision');
    assert.equal(init.method, 'GET');
    assert.ok(!url.pathname.includes('/sapi/'));
    assert.ok(!url.href.includes(API_SECRET));
    if (['/api/v3/account', '/api/v3/openOrders', '/api/v3/myTrades'].includes(url.pathname)) {
      assert.equal(init.headers['X-MBX-APIKEY'], API_KEY);
      const params = new URLSearchParams(url.search);
      const suppliedSignature = params.get('signature');
      params.delete('signature');
      assert.equal(suppliedSignature, signature(params.toString()));
      assert.equal(params.get('timestamp'), String(NOW));
      assert.equal(params.get('recvWindow'), '5000');
    } else {
      assert.equal(init.headers['X-MBX-APIKEY'], undefined);
      assert.equal(url.searchParams.has('signature'), false);
    }
  }

  const openOrders = calls.find(({ url }) => url.pathname.endsWith('/openOrders'));
  assert.equal(openOrders.url.searchParams.has('symbol'), false, 'open orders must be account-wide');
  const myTrades = calls.find(({ url }) => url.pathname.endsWith('/myTrades'));
  assert.equal(myTrades.url.searchParams.get('symbol'), 'BTCUSDT');
  assert.equal(myTrades.url.searchParams.get('limit'), '20');
  const klinesCall = calls.find(({ url }) => url.pathname.endsWith('/klines'));
  assert.equal(klinesCall.url.searchParams.get('interval'), '1m');
  assert.equal(klinesCall.url.searchParams.get('limit'), '24');
  const depthCall = calls.find(({ url }) => url.pathname.endsWith('/depth'));
  assert.equal(depthCall.url.searchParams.get('limit'), '5');

  key.fill(0);
  secret.fill(0);
});

test('read adapter rejects invalid symbols, unsafe limits, write endpoints and wrong methods', async () => {
  const client = new BinanceSpotTestnetClient({ fetchImpl: async () => response({}) });
  await assert.rejects(client.getMyTrades('BTC/USDT', API_KEY, API_SECRET), (error) =>
    error instanceof BinanceGatewayError && error.code === 'BINANCE_SYMBOL_INVALID');
  await assert.rejects(client.getKlines('btcusdt'), (error) =>
    error instanceof BinanceGatewayError && error.code === 'BINANCE_SYMBOL_INVALID');
  await assert.rejects(client.getMyTrades('BTCUSDT', API_KEY, API_SECRET, 101), (error) =>
    error instanceof BinanceGatewayError && error.code === 'BINANCE_LIMIT_INVALID');
  await assert.rejects(client.request('/api/v3/order', { method: 'POST' }), /allowlist/);
  await assert.rejects(client.request('/api/v3/openOrders', { method: 'POST' }), /allowlist/);
  await assert.rejects(client.request('/api/v3/order/test', { method: 'GET' }), /allowlist/);
});

test('symbol lookup rejects delisted or unknown Spot symbols', async () => {
  const client = new BinanceSpotTestnetClient({
    fetchImpl: async () => response({ symbols: [{ symbol: 'BTCUSDT', status: 'BREAK' }] }),
  });
  await assert.rejects(client.getSymbolInfo('BTCUSDT'), (error) =>
    error instanceof BinanceGatewayError && error.code === 'BINANCE_SYMBOL_NOT_TRADING');
});

test('Binance rate limits and upstream outages have explicit safe error codes', async () => {
  const limited = new BinanceSpotTestnetClient({ fetchImpl: async () => response({ code: -1003 }, 429) });
  await assert.rejects(limited.getTicker24hr('BTCUSDT'), (error) =>
    error instanceof BinanceGatewayError && error.code === 'BINANCE_RATE_LIMITED' && error.status === 429);
  const unavailable = new BinanceSpotTestnetClient({ fetchImpl: async () => response({ code: -1000 }, 503) });
  await assert.rejects(unavailable.getTicker24hr('BTCUSDT'), (error) =>
    error instanceof BinanceGatewayError && error.code === 'BINANCE_UNAVAILABLE' && error.status === 503);
});
