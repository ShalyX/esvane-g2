import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareDecimal,
  isDecimalMultiple,
  multiplyDecimal,
  spreadBasisPoints,
  validateLimitOrder,
} from '../src/trade-risk.js';

const intent = {
  symbol: 'BTCUSDT',
  side: 'BUY',
  orderType: 'LIMIT',
  timeInForce: 'GTC',
  price: '50000.00',
  quantity: '0.00100',
};
const symbolInfo = {
  symbol: 'BTCUSDT',
  status: 'TRADING',
  baseAsset: 'BTC',
  quoteAsset: 'USDT',
  filters: [
    { filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000.00', tickSize: '0.01' },
    { filterType: 'LOT_SIZE', minQty: '0.00001', maxQty: '9000.00000', stepSize: '0.00001' },
    { filterType: 'MIN_NOTIONAL', minNotional: '5.00' },
  ],
};
const bookTicker = { symbol: 'BTCUSDT', bidPrice: '49999.00', askPrice: '50001.00' };
const account = {
  canTrade: true,
  permissions: ['SPOT'],
  balances: [{ asset: 'USDT', free: '1000.00', locked: '0.00' }],
};
const tradeSettings = {
  symbol: 'BTCUSDT',
  quoteAsset: 'USDT',
  maxSpreadBps: 10,
};

function validate(overrides = {}) {
  return validateLimitOrder({
    intent,
    symbolInfo,
    bookTicker,
    account,
    tradeSettings,
    quoteAsOf: 1_800_000_000_000,
    now: 1_800_000_000_001,
    ...overrides,
  });
}

test('decimal arithmetic remains exact for price times quantity and filter steps', () => {
  assert.equal(multiplyDecimal('50000.00', '0.00100'), '50');
  assert.equal(compareDecimal('0.000000000000000001', '0.000000000000000002'), -1);
  assert.equal(isDecimalMultiple('0.00125', '0.00005'), true);
  assert.equal(isDecimalMultiple('0.00123', '0.00005'), false);
});

test('spread is measured in conservative integer basis points', () => {
  assert.equal(spreadBasisPoints('99.00', '101.00'), 200);
  assert.equal(spreadBasisPoints('100.00', '100.00'), null);
  assert.equal(spreadBasisPoints('101.00', '100.00'), null);
});

test('valid user-authored Spot Testnet LIMIT GTC order passes the configured risk gates', () => {
  const result = validate();
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.snapshot.notional, '50');
  assert.equal(result.snapshot.balanceAsset, 'USDT');
  assert.equal(result.snapshot.freeBalance, '1000.00');
});

test('missing configurable spread protection blocks preview rather than applying a default', () => {
  const result = validate({ tradeSettings: null });
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes('TRADE_RISK_LIMITS_NOT_CONFIGURED'));
});

test('stale quotes and unavailable account state fail closed', () => {
  const stale = validate({ quoteAsOf: 1_800_000_000_000, now: 1_800_000_005_001 });
  assert.ok(stale.errors.includes('QUOTE_STALE'));
  const unavailable = validate({ account: null });
  assert.ok(unavailable.errors.includes('SPOT_TRADING_UNAVAILABLE'));
});

test('price tick, quantity step and exchange minimum are enforced', () => {
  assert.ok(validate({ intent: { ...intent, price: '50000.001' } }).errors.includes('PRICE_TICK_SIZE_INVALID'));
  assert.ok(validate({ intent: { ...intent, quantity: '0.001001' } }).errors.includes('QUANTITY_STEP_SIZE_INVALID'));
  assert.ok(validate({ intent: { ...intent, quantity: '0.00001' } }).errors.includes('NOTIONAL_BELOW_EXCHANGE_MINIMUM'));
});

test('order size has no app-defined cap; Binance filters and free balance remain authoritative', () => {
  const result = validate({
    intent: { ...intent, quantity: '0.00300' },
    tradeSettings: { ...tradeSettings, maxOrderNotional: '49.99' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.notional, '150');
  assert.equal(Object.hasOwn(result.snapshot, 'maxOrderNotional'), false);
  const exchangeLimited = validate({
    intent: { ...intent, quantity: '0.00300' },
    symbolInfo: { ...symbolInfo, filters: [...symbolInfo.filters, { filterType: 'NOTIONAL', minNotional: '5.00', maxNotional: '120.00' }] },
  });
  assert.ok(exchangeLimited.errors.includes('NOTIONAL_ABOVE_EXCHANGE_MAXIMUM'));
  const balanceLimited = validate({
    intent: { ...intent, quantity: '0.00300' },
    account: { ...account, balances: [{ asset: 'USDT', free: '149.99' }] },
  });
  assert.ok(balanceLimited.errors.includes('INSUFFICIENT_FREE_BALANCE'));
});

test('spread protection and free balance are enforced for the selected side', () => {
  assert.ok(validate({
    bookTicker: { ...bookTicker, askPrice: '50120.00' },
  }).errors.includes('USER_MAX_SPREAD_EXCEEDED'));
  assert.ok(validate({
    account: { ...account, balances: [{ asset: 'USDT', free: '49.99' }] },
  }).errors.includes('INSUFFICIENT_FREE_BALANCE'));
  const sell = validate({
    intent: { ...intent, side: 'SELL' },
    account: { ...account, balances: [{ asset: 'BTC', free: '0.00099' }] },
  });
  assert.ok(sell.errors.includes('INSUFFICIENT_FREE_BALANCE'));
});

test('percent-price filters fail closed when their reference price is unavailable', () => {
  const withPercentFilter = {
    ...symbolInfo,
    filters: [...symbolInfo.filters, {
      filterType: 'PERCENT_PRICE',
      multiplierDown: '0.8',
      multiplierUp: '1.2',
      avgPriceMins: 5,
    }],
  };
  assert.ok(validate({ symbolInfo: withPercentFilter }).errors.includes('PERCENT_PRICE_REFERENCE_UNAVAILABLE'));
});

test('quote asset mismatch cannot reuse spread protection configured for another market', () => {
  assert.ok(validate({
    tradeSettings: { ...tradeSettings, quoteAsset: 'USDC' },
  }).errors.includes('TRADE_RISK_LIMITS_NOT_CONFIGURED'));
});

test('both exchange notional filters and percent-price reference bounds are enforced', () => {
  const filters = [
    ...symbolInfo.filters,
    { filterType: 'NOTIONAL', minNotional: '10.00', maxNotional: '60.00', avgPriceMins: 5 },
    { filterType: 'PERCENT_PRICE', multiplierDown: '0.90', multiplierUp: '1.10', avgPriceMins: 5 },
  ];
  const allowed = validate({
    symbolInfo: { ...symbolInfo, filters },
    referencePrice: '50000.00',
  });
  assert.equal(allowed.ok, true);

  const abovePercent = validate({
    intent: { ...intent, price: '56000.00' },
    symbolInfo: { ...symbolInfo, filters },
    referencePrice: '50000.00',
  });
  assert.ok(abovePercent.errors.includes('PRICE_PERCENT_FILTER_FAILED'));

  const aboveNotional = validate({
    intent: { ...intent, price: '50000.00', quantity: '0.00200' },
    symbolInfo: { ...symbolInfo, filters },
    referencePrice: '50000.00',
  });
  assert.ok(aboveNotional.errors.includes('NOTIONAL_ABOVE_EXCHANGE_MAXIMUM'));
});

test('symbol and exchange open-order limits plus projected MAX_POSITION are enforced', () => {
  const filters = [
    ...symbolInfo.filters,
    { filterType: 'MAX_NUM_ORDERS', maxNumOrders: 2 },
    { filterType: 'MAX_POSITION', maxPosition: '0.01000' },
  ];
  const exchangeFilters = [{ filterType: 'EXCHANGE_MAX_NUM_ORDERS', maxNumOrders: 3 }];
  const accountWithPosition = {
    ...account,
    balances: [
      { asset: 'BTC', free: '0.00400', locked: '0.00100' },
      { asset: 'USDT', free: '1000.00', locked: '0.00' },
    ],
  };
  const openOrders = [
    { symbol: 'BTCUSDT', side: 'BUY', status: 'NEW', origQty: '0.00500', executedQty: '0.00100' },
    { symbol: 'ETHUSDT', side: 'BUY', status: 'NEW', origQty: '1.00000', executedQty: '0.00000' },
  ];
  const projectedTooHigh = validate({
    intent: { ...intent, quantity: '0.00200' },
    symbolInfo: { ...symbolInfo, filters, exchangeFilters },
    account: accountWithPosition,
    openOrders,
  });
  assert.ok(projectedTooHigh.errors.includes('MAX_POSITION_EXCEEDED'));

  const positionAllowed = validate({
    intent: { ...intent, quantity: '0.00100' },
    symbolInfo: { ...symbolInfo, filters, exchangeFilters },
    account: accountWithPosition,
    openOrders,
  });
  assert.equal(positionAllowed.ok, true);
  assert.equal(positionAllowed.snapshot.projectedPosition, '0.01');

  const symbolOrderLimit = validate({
    symbolInfo: { ...symbolInfo, filters: [...filters.filter((item) => item.filterType !== 'MAX_POSITION'), { filterType: 'MAX_NUM_ORDERS', maxNumOrders: 2 }] },
    openOrders: [
      ...openOrders,
      { symbol: 'BTCUSDT', side: 'SELL', status: 'PARTIALLY_FILLED', origQty: '0.00200', executedQty: '0.00100' },
    ],
  });
  assert.ok(symbolOrderLimit.errors.includes('MAX_NUM_ORDERS_EXCEEDED'));

  const exchangeOrderLimit = validate({
    symbolInfo: { ...symbolInfo, filters: symbolInfo.filters, exchangeFilters: [{ filterType: 'EXCHANGE_MAX_NUM_ORDERS', maxNumOrders: 2 }] },
    openOrders,
  });
  assert.ok(exchangeOrderLimit.errors.includes('EXCHANGE_MAX_NUM_ORDERS_EXCEEDED'));
});

test('MAX_POSITION includes open BUY orders across quote pairs sharing the same base asset', () => {
  const filters = [
    ...symbolInfo.filters,
    { filterType: 'MAX_POSITION', maxPosition: '0.01000' },
  ];
  const accountWithPosition = {
    ...account,
    balances: [
      { asset: 'BTC', free: '0.00400', locked: '0.00100' },
      { asset: 'USDT', free: '1000.00', locked: '0.00' },
    ],
  };
  const result = validate({
    intent: { ...intent, quantity: '0.00100' },
    symbolInfo: { ...symbolInfo, filters, baseAssetSymbols: ['BTCUSDT', 'BTCBUSD'] },
    account: accountWithPosition,
    openOrders: [
      { symbol: 'BTCUSDT', side: 'BUY', status: 'NEW', origQty: '0.00500', executedQty: '0.00100' },
      { symbol: 'BTCBUSD', side: 'BUY', status: 'NEW', origQty: '0.00100', executedQty: '0.00000' },
    ],
  });
  assert.ok(result.errors.includes('MAX_POSITION_EXCEEDED'));
});
