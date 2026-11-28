import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  BinanceGatewayError,
  BinanceSpotTestnetClient,
  BINANCE_SPOT_TESTNET_BASE_URL,
} from '../src/binance.js';

const API_KEY = 'TESTNET_API_KEY_1234567890';
const API_SECRET = 'testnet-secret-never-return-this';
const account = { uid: 12345678, canTrade: true, permissions: ['SPOT'] };
const exchangeInfo = {
  symbols: [{
    symbol: 'BTCUSDT',
    status: 'TRADING',
    filters: [
      { filterType: 'PRICE_FILTER', minPrice: '0.01000000', maxPrice: '1000000.00000000', tickSize: '0.01000000' },
      { filterType: 'LOT_SIZE', minQty: '0.00001000', maxQty: '9000.00000000', stepSize: '0.00001000' },
      { filterType: 'MIN_NOTIONAL', minNotional: '5.00000000' },
    ],
  }],
};

function signedPayload(payload, secret) {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('connection requires SPOT account permission and a successful non-executing TRADE check', async () => {
  const calls = [];
  const client = new BinanceSpotTestnetClient({
    clock: () => 1_800_000_000_000,
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      calls.push({ url, init });
      if (url.pathname.endsWith('/account')) return response(account);
      if (url.pathname.endsWith('/exchangeInfo')) return response(exchangeInfo);
      if (url.pathname.endsWith('/ticker/bookTicker')) return response({ symbol: 'BTCUSDT', askPrice: '50000.01' });
      if (url.pathname.endsWith('/order/test')) return response({});
      return response({ code: -1 }, 404);
    },
  });

  const result = await client.verifyConnection(Buffer.from(API_KEY), Buffer.from(API_SECRET));
  assert.deepEqual(result.permissions, ['SPOT']);
  assert.equal(result.canTrade, true);
  assert.equal(result.tradePermissionVerified, true);
  assert.equal(calls.length, 4);

  for (const call of calls) {
    assert.equal(call.url.origin, 'https://testnet.binance.vision');
    assert.ok(call.url.pathname.startsWith('/api/v3/'));
    assert.ok(!call.url.pathname.includes('/sapi/'));
    assert.ok(!call.url.pathname.toLowerCase().includes('withdraw'));
    if (call.init.headers['X-MBX-APIKEY']) {
      assert.equal(call.init.headers['X-MBX-APIKEY'], API_KEY);
    } else {
      assert.ok(call.url.pathname.endsWith('/exchangeInfo') || call.url.pathname.endsWith('/ticker/bookTicker'));
    }
    assert.ok(!JSON.stringify(call.init).includes(API_SECRET));
    assert.ok(!call.url.href.includes(API_SECRET));
  }

  const accountCall = calls.find((call) => call.url.pathname.endsWith('/account'));
  const accountParams = new URLSearchParams(accountCall.url.search);
  const accountSignature = accountParams.get('signature');
  accountParams.delete('signature');
  assert.equal(accountSignature, signedPayload(accountParams.toString(), API_SECRET));

  const orderTestCall = calls.find((call) => call.url.pathname.endsWith('/order/test'));
  const orderParams = new URLSearchParams(orderTestCall.init.body);
  const orderSignature = orderParams.get('signature');
  orderParams.delete('signature');
  assert.equal(orderSignature, signedPayload(orderParams.toString(), API_SECRET));
  assert.equal(orderParams.get('symbol'), 'BTCUSDT');
  assert.equal(orderParams.get('side'), 'BUY');
  assert.equal(Number(orderParams.get('price')) * Number(orderParams.get('quantity')) >= 5, true);
  assert.equal(BINANCE_SPOT_TESTNET_BASE_URL, 'https://testnet.binance.vision/api');
});

test('connection rejects account without SPOT permission before trade probe', async () => {
  let tradeProbeCalled = false;
  const client = new BinanceSpotTestnetClient({
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/account')) return response({ ...account, permissions: ['MARGIN'] });
      if (url.pathname.endsWith('/order/test')) tradeProbeCalled = true;
      return response({});
    },
  });
  await assert.rejects(
    client.verifyConnection(API_KEY, API_SECRET),
    (error) => error instanceof BinanceGatewayError && error.code === 'SPOT_PERMISSION_REQUIRED',
  );
  assert.equal(tradeProbeCalled, false);
});

test('connection rejects account with Spot trading disabled', async () => {
  const client = new BinanceSpotTestnetClient({
    fetchImpl: async () => response({ ...account, canTrade: false }),
  });
  await assert.rejects(
    client.verifyConnection(API_KEY, API_SECRET),
    (error) => error instanceof BinanceGatewayError && error.code === 'ACCOUNT_SPOT_TRADING_DISABLED',
  );
});

test('connection rejects a key without Spot TRADE permission', async () => {
  const client = new BinanceSpotTestnetClient({
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/account')) return response(account);
      if (url.pathname.endsWith('/exchangeInfo')) return response(exchangeInfo);
      if (url.pathname.endsWith('/ticker/bookTicker')) return response({ askPrice: '50000.01' });
      if (url.pathname.endsWith('/order/test')) return response({ code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' }, 401);
      return response({});
    },
  });
  await assert.rejects(
    client.verifyConnection(API_KEY, API_SECRET),
    (error) => error instanceof BinanceGatewayError && error.code === 'SPOT_TRADE_PERMISSION_REQUIRED',
  );
});

test('Spot Testnet order submit, lookup and cancel use only the exact signed LIMIT GTC routes', async () => {
  const calls = [];
  const client = new BinanceSpotTestnetClient({
    clock: () => 1_800_000_000_000,
    fetchImpl: async (input, init) => {
      const url = new URL(input);
      calls.push({ url, init });
      if (init.method === 'POST') return response({ orderId: 1001, status: 'NEW', executedQty: '0', cummulativeQuoteQty: '0' });
      if (init.method === 'GET') return response({ orderId: 1001, status: 'NEW', executedQty: '0', cummulativeQuoteQty: '0' });
      if (init.method === 'DELETE') return response({ orderId: 1001, status: 'CANCELED', executedQty: '0', cummulativeQuoteQty: '0' });
      return response({ code: -1 }, 405);
    },
  });
  const placed = await client.placeLimitOrder({
    symbol: 'BTCUSDT',
    side: 'BUY',
    price: '50000.00',
    quantity: '0.00100',
    clientOrderId: 'ESV0123456789abcdef0123456789abcd',
  }, API_KEY, API_SECRET);
  assert.equal(placed.status, 'NEW');
  const queried = await client.getOrder('BTCUSDT', 'ESV0123456789abcdef0123456789abcd', API_KEY, API_SECRET);
  assert.equal(queried.orderId, 1001);
  const canceled = await client.cancelOrder('BTCUSDT', 'ESV0123456789abcdef0123456789abcd', API_KEY, API_SECRET, '1001');
  assert.equal(canceled.status, 'CANCELED');
  await client.getOrder('BTCUSDT', 'ESV0123456789abcdef0123456789abcd', API_KEY, API_SECRET, '1001');

  assert.deepEqual(calls.map((call) => call.init.method), ['POST', 'GET', 'DELETE', 'GET']);
  assert.equal(calls[1].url.searchParams.get('origClientOrderId'), 'ESV0123456789abcdef0123456789abcd');
  for (const params of [new URLSearchParams(calls[2].init.body), calls[3].url.searchParams]) {
    assert.equal(params.get('orderId'), '1001');
    assert.equal(params.has('origClientOrderId'), false);
  }
  for (const call of calls) {
    assert.equal(call.url.origin, 'https://testnet.binance.vision');
    assert.equal(call.url.pathname, '/api/v3/order');
    assert.equal(call.init.headers['X-MBX-APIKEY'], API_KEY);
    assert.ok(!JSON.stringify(call.init).includes(API_SECRET));
    const params = new URLSearchParams(call.init.body || call.url.search.slice(1));
    const signature = params.get('signature');
    params.delete('signature');
    assert.equal(signature, signedPayload(params.toString(), API_SECRET));
  }
  const submitted = new URLSearchParams(calls[0].init.body);
  assert.equal(submitted.get('symbol'), 'BTCUSDT');
  assert.equal(submitted.get('side'), 'BUY');
  assert.equal(submitted.get('type'), 'LIMIT');
  assert.equal(submitted.get('timeInForce'), 'GTC');
  assert.equal(submitted.get('newClientOrderId'), 'ESV0123456789abcdef0123456789abcd');
});

test('order write allowlist rejects every unapproved method and malformed order input', async () => {
  const client = new BinanceSpotTestnetClient({ fetchImpl: async () => response({}) });
  await assert.rejects(client.request('/api/v3/order', { method: 'PUT' }), /allowlist/);
  await assert.rejects(client.request('/api/v3/account', { method: 'POST' }), /allowlist/);
  await assert.rejects(client.placeLimitOrder({
    symbol: 'BTCUSDT', side: 'MARKET', price: '50000', quantity: '0.001',
    clientOrderId: 'ESV0123456789abcdef0123456789abcd',
  }, API_KEY, API_SECRET), (error) => error instanceof BinanceGatewayError && error.code === 'BINANCE_ORDER_PARAMETERS_INVALID');
  await assert.rejects(client.placeLimitOrder({
    symbol: 'BTCUSDT', side: 'BUY', price: '50000', quantity: '0.001',
    clientOrderId: 'invalid client id with spaces',
  }, API_KEY, API_SECRET), (error) => error instanceof BinanceGatewayError && error.code === 'BINANCE_ORDER_PARAMETERS_INVALID');
});

test('average-price reference is retrieved from the fixed Spot Testnet origin', async () => {
  const client = new BinanceSpotTestnetClient({
    fetchImpl: async (input) => {
      const url = new URL(input);
      assert.equal(url.origin, 'https://testnet.binance.vision');
      assert.equal(url.pathname, '/api/v3/avgPrice');
      assert.equal(url.searchParams.get('symbol'), 'BTCUSDT');
      return response({ mins: 5, price: '50000.00' });
    },
  });
  assert.deepEqual(await client.getAveragePrice('BTCUSDT'), { mins: 5, price: '50000.00' });
});

test('symbol metadata includes exchange-wide filters and same-base symbols for position checks', async () => {
  const client = new BinanceSpotTestnetClient({
    fetchImpl: async () => response({
      exchangeFilters: [{ filterType: 'EXCHANGE_MAX_NUM_ORDERS', maxNumOrders: 200 }],
      symbols: [
        { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', filters: [] },
        { symbol: 'BTCBUSD', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'BUSD', filters: [] },
        { symbol: 'ETHUSDT', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT', filters: [] },
      ],
    }),
  });
  const info = await client.getSymbolInfo('BTCUSDT');
  assert.deepEqual(info.exchangeFilters, [{ filterType: 'EXCHANGE_MAX_NUM_ORDERS', maxNumOrders: 200 }]);
  assert.deepEqual(info.baseAssetSymbols, ['BTCUSDT', 'BTCBUSD']);
});
