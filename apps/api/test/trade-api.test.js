import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { derivePairingPepper, SecretVault } from '../src/crypto.js';
import { openDatabase } from '../src/db.js';
import { SpotGuardStore } from '../src/store.js';
import { createApiServer } from '../src/server.js';

const ORIGIN = 'http://127.0.0.1:5173';

async function withTradeServer(run, {
  changeBookAfterPreview = false, extraSymbolFilters = [], exchangeFilters = [], openOrders = [],
  missFirstCancelLookup = false,
} = {}) {
  const key = randomBytes(32);
  const vault = new SecretVault(key);
  const db = openDatabase(':memory:');
  let now = 1_800_000_000_000;
  const clock = () => now;
  const pairingPepper = derivePairingPepper(key);
  const store = new SpotGuardStore({ db, vault, pairingPepper, clock });
  const owner = store.resolveOrCreateUserIdentity({ provider: 'auth0', providerSubject: 'auth0|trade-api-owner' });
  const connected = store.createOwnedConnection({
    ownerUserId: owner.userId,
    apiKey: 'BINANCE_TESTNET_API_KEY_123456',
    apiSecret: 'BINANCE_TESTNET_API_SECRET_123456',
    account: { uid: 'trade-api-owner', permissions: ['SPOT'], canTrade: true },
  });
  store.saveSelectedSymbol(connected.connectionId, 'BTCUSDT');

  const pairing = store.createPairingChallenge({ deviceLabel: 'Even Realities G2' });
  assert.equal(store.approvePairing({
    setupToken: connected.setupToken,
    pairingCode: pairing.pairingCode,
  }).ok, true);
  const paired = store.pollPairing({ challengeId: pairing.challengeId, pollToken: pairing.pollToken });
  assert.equal(paired.status, 'PAIRED');
  store.acknowledgePairing({ challengeId: pairing.challengeId, pollToken: pairing.pollToken });
  const companionCreated = store.createCompanionSession(connected.setupToken);

  let placeCalls = 0;
  let getOrderCalls = 0;
  let cancelCalls = 0;
  let providerStatus = 'NEW';
  let canceledLookups = 0;
  let bookAsk = '50001.00';
  const symbolInfo = {
    symbol: 'BTCUSDT',
    status: 'TRADING',
    baseAsset: 'BTC',
    quoteAsset: 'USDT',
    filters: [
      { filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000.00', tickSize: '0.01' },
      { filterType: 'LOT_SIZE', minQty: '0.00001', maxQty: '9000.00000', stepSize: '0.00001' },
      { filterType: 'MIN_NOTIONAL', minNotional: '5.00' },
      ...extraSymbolFilters,
    ],
    exchangeFilters,
  };
  const binance = {
    async getSymbolInfo(symbol) { assert.equal(symbol, 'BTCUSDT'); return symbolInfo; },
    async getBookTicker(symbol) {
      assert.equal(symbol, 'BTCUSDT');
      return { symbol, bidPrice: '49999.00', askPrice: bookAsk };
    },
    async getOpenOrders(apiKey, apiSecret) {
      assert.ok(apiKey.length && apiSecret.length);
      return openOrders;
    },
    async getSpotAccount(apiKey, apiSecret) {
      assert.equal(apiKey.toString('utf8'), 'BINANCE_TESTNET_API_KEY_123456');
      assert.equal(apiSecret.toString('utf8'), 'BINANCE_TESTNET_API_SECRET_123456');
      return {
        canTrade: true,
        permissions: ['SPOT'],
        balances: [
          { asset: 'BTC', free: '0.01000', locked: '0.00000' },
          { asset: 'USDT', free: '1000.00', locked: '0.00' },
        ],
      };
    },
    async placeLimitOrder(order, apiKey, apiSecret) {
      placeCalls += 1;
      assert.equal(order.symbol, 'BTCUSDT');
      assert.equal(order.side, 'BUY');
      assert.equal(order.price, '50001.00');
      assert.equal(order.quantity, '0.00100');
      assert.ok(apiKey.length && apiSecret.length);
      return { orderId: 7001, status: 'NEW', executedQty: '0', cummulativeQuoteQty: '0' };
    },
    async getOrder(symbol, clientOrderId, apiKey, apiSecret, providerOrderId) {
      getOrderCalls += 1;
      assert.equal(symbol, 'BTCUSDT');
      assert.ok(apiKey.length && apiSecret.length);
      if (providerStatus === 'CANCELED') {
        if (providerOrderId !== '7001') throw new Error('Original client ID was replaced');
        if (++canceledLookups === 1 && missFirstCancelLookup) throw new Error('Lookup temporarily unavailable');
      }
      return { orderId: 7001, status: providerStatus, executedQty: '0', cummulativeQuoteQty: '0' };
    },
    async cancelOrder(symbol, clientOrderId, apiKey, apiSecret, providerOrderId) {
      cancelCalls += 1;
      assert.equal(symbol, 'BTCUSDT');
      assert.ok(clientOrderId.startsWith('ESV'));
      assert.equal(providerOrderId, '7001');
      assert.ok(apiKey.length && apiSecret.length);
      providerStatus = 'CANCELED';
      return { orderId: 7001, status: 'CANCELED' };
    },
  };
  const config = {
    nodeEnv: 'development',
    allowedOrigins: new Set([ORIGIN]),
    requestBodyLimitBytes: 16 * 1024,
    pairingTtlSeconds: 300,
    setupTokenTtlSeconds: 900,
    sessionTtlSeconds: 3600,
    trustProxy: false,
  };
  const server = createApiServer({ config, store, binance, clock });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;

  try {
    await run({
      base, store, db, vault, owner, connected, paired,
      companionToken: companionCreated.accessToken,
      getPlaceCalls: () => placeCalls,
      getOrderCalls: () => getOrderCalls,
      getCancelCalls: () => cancelCalls,
      changeBook: () => { bookAsk = changeBookAfterPreview ? '50002.00' : '50001.00'; },
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    vault.destroy();
    key.fill(0);
  }
}

async function grantCapability(base, sessionToken, companionToken) {
  const challengeResponse = await fetch(base + '/api/v1/session/trade-capability/challenges', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + sessionToken },
  });
  assert.equal(challengeResponse.status, 201);
  const challenge = await challengeResponse.json();

  const approved = await fetch(base + '/api/v1/companion/trading-access/approve', {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      Authorization: 'Bearer ' + companionToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ pairingCode: challenge.pairingCode }),
  });
  assert.equal(approved.status, 200);
  const approval = await approved.json();
  assert.equal(approval.status, 'APPROVED');

  const poll = await fetch(base + '/api/v1/session/trade-capability/challenges/' + challenge.challengeId, {
    headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
  });
  assert.equal(poll.status, 200);
  const delivered = await poll.json();
  assert.equal(delivered.status, 'APPROVED');
  assert.ok(delivered.capabilityToken);

  const ack = await fetch(base + '/api/v1/session/trade-capability/challenges/' + challenge.challengeId + '/ack', {
    method: 'POST',
    headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
  });
  assert.equal(ack.status, 200);
  return delivered.capabilityToken;
}

async function configureAndCreateDraft(base, companionToken) {
  const settings = await fetch(base + '/api/v1/companion/trade-settings', {
    headers: { Authorization: 'Bearer ' + companionToken },
  });
  assert.equal(settings.status, 200);
  const initial = await settings.json();
  assert.equal(initial.configured, false);
  assert.equal(initial.quoteAsset, 'USDT');

  const saved = await fetch(base + '/api/v1/companion/trade-settings', {
    method: 'PUT',
    headers: {
      Origin: ORIGIN,
      Authorization: 'Bearer ' + companionToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ maxSpreadBps: 10 }),
  });
  assert.equal(saved.status, 200);

  const draft = await fetch(base + '/api/v1/companion/trade-intents', {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      Authorization: 'Bearer ' + companionToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ side: 'BUY', price: '50000.00', quantity: '0.00100' }),
  });
  assert.equal(draft.status, 201);
  return (await draft.json()).intent;
}

test('signed-in companion can re-pair to its existing connection without replacing the draft', async () => {
  await withTradeServer(async ({ base, store, paired, companionToken, getPlaceCalls }) => {
    const draft = await configureAndCreateDraft(base, companionToken);
    const oldCapability = await grantCapability(base, paired.sessionToken, companionToken);
    const previewResponse = await fetch(base + '/api/v1/trade-intents/' + draft.intentId + '/preview', {
      method: 'POST', headers: { Authorization: 'Bearer ' + oldCapability },
    });
    assert.equal(previewResponse.status, 201);
    const { previewId } = await previewResponse.json();
    const challenge = store.createPairingChallenge({ deviceLabel: 'G2 recovery' });
    const approve = (origin, token) => fetch(base + '/api/v1/companion/pairing/approve', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ pairingCode: challenge.pairingCode, recoverDraft: true }),
    });
    assert.equal((await approve('https://untrusted.example', companionToken)).status, 403);
    assert.equal((await approve(ORIGIN, paired.sessionToken)).status, 401);
    assert.equal((await approve(ORIGIN, companionToken)).status, 200);
    assert.equal((await approve(ORIGIN, companionToken)).status, 422);

    const result = store.pollPairing({ challengeId: challenge.challengeId, pollToken: challenge.pollToken });
    assert.equal(result.status, 'PAIRED');
    const session = await fetch(base + '/api/v1/session', {
      headers: { Authorization: 'Bearer ' + result.sessionToken },
    });
    assert.equal(session.status, 200);
    assert.deepEqual((await session.json()).session.scopes, ['session:read']);
    const current = await fetch(base + '/api/v1/companion/trade-intents/current', {
      headers: { Authorization: 'Bearer ' + companionToken },
    });
    const recovered = (await current.json()).intent;
    assert.ok(recovered.pairedDeviceId);
    assert.equal(recovered.status, 'DRAFT');
    for (const key of ['intentId', 'sourceSignalId', 'symbol', 'side', 'price', 'quantity']) {
      assert.equal(recovered[key], draft[key]);
    }
    assert.equal(store.db.prepare('SELECT status FROM trade_previews WHERE id = ?').get(previewId).status, 'INVALIDATED');
    assert.equal(getPlaceCalls(), 0);
  });
});

test('G2 receives a separate trade capability; immutable preview confirms one Spot Testnet order idempotently', async () => {
  await withTradeServer(async ({ base, paired, companionToken, getPlaceCalls, getOrderCalls, getCancelCalls }) => {
    const readSession = await fetch(base + '/api/v1/session', {
      headers: { Authorization: 'Bearer ' + paired.sessionToken },
    });
    assert.equal(readSession.status, 200);
    assert.deepEqual((await readSession.json()).session.scopes, ['session:read']);

    const capabilityToken = await grantCapability(base, paired.sessionToken, companionToken);
    const capabilityHeader = { Authorization: 'Bearer ' + capabilityToken };
    const intent = await configureAndCreateDraft(base, companionToken);

    const current = await fetch(base + '/api/v1/trade-intents/current', { headers: capabilityHeader });
    assert.equal(current.status, 200);
    assert.equal((await current.json()).intent.intentId, intent.intentId);

    const companionDraft = await fetch(base + '/api/v1/companion/trade-intents/current', {
      headers: { Authorization: 'Bearer ' + companionToken },
    });
    assert.equal(companionDraft.status, 200);
    assert.equal((await companionDraft.json()).intent.intentId, intent.intentId);

    const previewResponse = await fetch(base + '/api/v1/trade-intents/' + intent.intentId + '/preview', {
      method: 'POST',
      headers: capabilityHeader,
    });
    assert.equal(previewResponse.status, 201);
    const stalePreview = await previewResponse.json();

    const editDraft = await fetch(base + '/api/v1/companion/trade-intents/' + intent.intentId, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + companionToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', price: '50001.00', quantity: '0.00100' }),
    });
    assert.equal(editDraft.status, 200);
    assert.equal((await editDraft.json()).previousPreviewInvalidated, true);

    const staleConfirm = await fetch(base + '/api/v1/trade-previews/' + stalePreview.previewId + '/confirm', {
      method: 'POST',
      headers: { ...capabilityHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmationToken: stalePreview.confirmationToken, idempotencyKey: 'g2-stale-preview-key-0001' }),
    });
    assert.equal(staleConfirm.status, 409);

    const previewResponse2 = await fetch(base + '/api/v1/trade-intents/' + intent.intentId + '/preview', {
      method: 'POST',
      headers: capabilityHeader,
    });
    assert.equal(previewResponse2.status, 201);
    const preview = await previewResponse2.json();
    assert.equal(preview.canonicalOrder.orderType, 'LIMIT');
    assert.equal(preview.canonicalOrder.timeInForce, 'GTC');
    assert.equal(preview.canonicalOrder.price, '50001.00');
    assert.equal(preview.riskSnapshot.notional, '50.001');
    assert.equal(Object.hasOwn(preview.riskSnapshot, 'maxOrderNotional'), false);
    assert.ok(preview.confirmationToken);

    const confirmPayload = {
      confirmationToken: preview.confirmationToken,
      idempotencyKey: 'g2-confirmation-key-0001',
    };
    const confirm = await fetch(base + '/api/v1/trade-previews/' + preview.previewId + '/confirm', {
      method: 'POST',
      headers: { ...capabilityHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify(confirmPayload),
    });
    assert.equal(confirm.status, 200);
    const accepted = await confirm.json();
    assert.equal(accepted.order.status, 'NEW');
    assert.equal(getPlaceCalls(), 1);
    assert.equal(getOrderCalls(), 1);

    const duplicate = await fetch(base + '/api/v1/trade-previews/' + preview.previewId + '/confirm', {
      method: 'POST',
      headers: { ...capabilityHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify(confirmPayload),
    });
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);
    assert.equal(getPlaceCalls(), 1, 'idempotent confirmation must never POST a second order');

    const orders = await fetch(base + '/api/v1/orders', { headers: capabilityHeader });
    assert.equal(orders.status, 200);
    const listed = await orders.json();
    assert.equal(listed.orders.length, 1);
    assert.equal(listed.orders[0].clientOrderId, accepted.order.clientOrderId);

    const orderUrl = base + '/api/v1/orders/' + accepted.order.orderId;
    const cancel = () => fetch(orderUrl + '/cancel', { method: 'POST', headers: capabilityHeader });
    const canceled = await Promise.all([cancel(), cancel()]);
    const results = await Promise.all(canceled.map((response) => response.json()));
    assert.ok(canceled.every((response) => response.status === 200));
    assert.ok(results.some((result) => result.order.status === 'CANCELED'));
    assert.equal(getCancelCalls(), 1);
    assert.equal(getOrderCalls(), 2);
    const reconciled = await fetch(orderUrl, { headers: capabilityHeader });
    const final = (await reconciled.json()).order;
    assert.equal(final.status, 'CANCELED');
    assert.equal(final.providerOrderId, '7001');
    assert.equal(getOrderCalls(), 3);

    const devices = await fetch(base + '/api/v1/companion/devices', {
      headers: { Authorization: 'Bearer ' + companionToken },
    });
    assert.equal(devices.status, 200);
    const device = (await devices.json()).devices[0];
    assert.equal(device.tradeEnabled, true);

    const revoke = await fetch(base + '/api/v1/companion/devices/' + device.deviceId + '/trading-access/revoke', {
      method: 'POST',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + companionToken },
    });
    assert.equal(revoke.status, 200);

    const afterRevoke = await fetch(base + '/api/v1/orders', { headers: capabilityHeader });
    assert.equal(afterRevoke.status, 401);
    const readStillValid = await fetch(base + '/api/v1/session', {
      headers: { Authorization: 'Bearer ' + paired.sessionToken },
    });
    assert.equal(readStillValid.status, 200);
    assert.deepEqual((await readStillValid.json()).session.scopes, ['session:read']);
  }, { missFirstCancelLookup: true });
});

test('changed market state invalidates the immutable preview and sends no order', async () => {
  await withTradeServer(async ({ base, paired, companionToken, getPlaceCalls, changeBook }) => {
    const capabilityToken = await grantCapability(base, paired.sessionToken, companionToken);
    const intent = await configureAndCreateDraft(base, companionToken);
    const previewResponse = await fetch(base + '/api/v1/trade-intents/' + intent.intentId + '/preview', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + capabilityToken },
    });
    assert.equal(previewResponse.status, 201);
    const preview = await previewResponse.json();

    changeBook();
    const confirm = await fetch(base + '/api/v1/trade-previews/' + preview.previewId + '/confirm', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + capabilityToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmationToken: preview.confirmationToken,
        idempotencyKey: 'g2-confirmation-key-0002',
      }),
    });
    assert.equal(confirm.status, 409);
    assert.equal((await confirm.json()).error, 'TRADE_PREVIEW_INVALIDATED');
    assert.equal(getPlaceCalls(), 0);
    const headers = { Authorization: 'Bearer ' + capabilityToken };
    const current = await fetch(base + '/api/v1/trade-intents/current', { headers });
    assert.equal((await current.json()).intent.intentId, intent.intentId);
    const refreshed = await fetch(base + '/api/v1/trade-intents/' + intent.intentId + '/preview', {
      method: 'POST', headers,
    });
    assert.equal(refreshed.status, 201);
    const nextPreview = await refreshed.json();
    assert.notEqual(nextPreview.previewId, preview.previewId);
    assert.deepEqual(nextPreview.canonicalOrder, preview.canonicalOrder);
    assert.equal(getPlaceCalls(), 0);
  }, { changeBookAfterPreview: true });
});

test('an order above the former custom notional cap passes when exchange and balance checks pass', async () => {
  await withTradeServer(async ({ base, paired, companionToken }) => {
    const capabilityToken = await grantCapability(base, paired.sessionToken, companionToken);
    const intent = await configureAndCreateDraft(base, companionToken);
    const edited = await fetch(base + '/api/v1/companion/trade-intents/' + intent.intentId, {
      method: 'PATCH',
      headers: { Origin: ORIGIN, Authorization: 'Bearer ' + companionToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: 'BTCUSDT', side: 'BUY', price: '50000.00', quantity: '0.00300' }),
    });
    assert.equal(edited.status, 200);
    const response = await fetch(base + '/api/v1/trade-intents/' + intent.intentId + '/preview', {
      method: 'POST', headers: { Authorization: 'Bearer ' + capabilityToken },
    });
    assert.equal(response.status, 201);
    const preview = await response.json();
    assert.equal(preview.riskSnapshot.notional, '150');
    assert.equal(Object.hasOwn(preview.riskSnapshot, 'maxOrderNotional'), false);
  });
});

test('read-only G2 session cannot access trade endpoints and missing spread protection prevents draft creation', async () => {
  await withTradeServer(async ({ base, paired, companionToken }) => {
    const denied = await fetch(base + '/api/v1/orders', {
      headers: { Authorization: 'Bearer ' + paired.sessionToken },
    });
    assert.equal(denied.status, 401);

    const withoutSpreadProtection = await fetch(base + '/api/v1/companion/trade-intents', {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        Authorization: 'Bearer ' + companionToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ side: 'BUY', price: '50000.00', quantity: '0.00100' }),
    });
    assert.equal(withoutSpreadProtection.status, 409);
    assert.equal((await withoutSpreadProtection.json()).error, 'TRADE_RISK_LIMITS_NOT_CONFIGURED');
  });
});

test('server fetches open orders and blocks a preview when Binance order-count filters would be exceeded', async () => {
  await withTradeServer(async ({ base, paired, companionToken, getPlaceCalls }) => {
    const capabilityToken = await grantCapability(base, paired.sessionToken, companionToken);
    const intent = await configureAndCreateDraft(base, companionToken);
    const preview = await fetch(base + '/api/v1/trade-intents/' + intent.intentId + '/preview', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + capabilityToken },
    });
    assert.equal(preview.status, 409);
    assert.equal((await preview.json()).error, 'TRADE_RISK_CHECK_FAILED');
    assert.equal(getPlaceCalls(), 0);
  }, {
    extraSymbolFilters: [{ filterType: 'MAX_NUM_ORDERS', maxNumOrders: 1 }],
    exchangeFilters: [{ filterType: 'EXCHANGE_MAX_NUM_ORDERS', maxNumOrders: 10 }],
    openOrders: [
      { symbol: 'BTCUSDT', side: 'BUY', status: 'NEW', origQty: '0.00100', executedQty: '0' },
    ],
  });
});
