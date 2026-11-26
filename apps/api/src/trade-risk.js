const DECIMAL = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/;

export function parseDecimal(value, { positive = false } = {}) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const match = value.match(DECIMAL);
  if (!match || (match[1] && match[1].length > 18)) return null;
  const scale = match[1]?.length || 0;
  const units = BigInt(value.replace('.', ''));
  if (positive && units <= 0n) return null;
  return { units, scale };
}

function align(a, b) {
  const scale = Math.max(a.scale, b.scale);
  return {
    scale,
    a: a.units * (10n ** BigInt(scale - a.scale)),
    b: b.units * (10n ** BigInt(scale - b.scale)),
  };
}

export function compareDecimal(left, right) {
  const a = parseDecimal(left);
  const b = parseDecimal(right);
  if (!a || !b) throw new TypeError('DECIMAL_INVALID');
  const values = align(a, b);
  return values.a < values.b ? -1 : values.a > values.b ? 1 : 0;
}

export function multiplyDecimal(left, right) {
  const a = parseDecimal(left, { positive: true });
  const b = parseDecimal(right, { positive: true });
  if (!a || !b) throw new TypeError('DECIMAL_INVALID');
  return formatDecimal(a.units * b.units, a.scale + b.scale);
}

export function isDecimalMultiple(value, step) {
  const a = parseDecimal(value, { positive: true });
  const b = parseDecimal(step, { positive: true });
  if (!a || !b) return false;
  const values = align(a, b);
  return values.a % values.b === 0n;
}

export function formatDecimal(units, scale) {
  const factor = 10n ** BigInt(scale);
  const whole = units / factor;
  const fraction = String(units % factor).padStart(scale, '0').replace(/0+$/, '');
  return fraction ? String(whole) + '.' + fraction : String(whole);
}

function addDecimal(left, right) {
  const a = parseDecimal(left);
  const b = parseDecimal(right);
  if (!a || !b) return null;
  const values = align(a, b);
  return formatDecimal(values.a + values.b, values.scale);
}

function subtractDecimal(left, right) {
  const a = parseDecimal(left);
  const b = parseDecimal(right);
  if (!a || !b) return null;
  const values = align(a, b);
  if (values.a < values.b) return null;
  return formatDecimal(values.a - values.b, values.scale);
}

export function spreadBasisPoints(bidPrice, askPrice) {
  const bid = parseDecimal(bidPrice, { positive: true });
  const ask = parseDecimal(askPrice, { positive: true });
  if (!bid || !ask) return null;
  const values = align(bid, ask);
  if (values.a <= 0n || values.b <= values.a) return null;
  const difference = values.b - values.a;
  const sum = values.b + values.a;
  return Number((difference * 20000n + sum - 1n) / sum);
}

function filterMap(symbolInfo) {
  return new Map((Array.isArray(symbolInfo?.filters) ? symbolInfo.filters : [])
    .filter((item) => item && typeof item.filterType === 'string')
    .map((item) => [item.filterType, item]));
}

function activeLimit(value) {
  const parsed = parseDecimal(value);
  return Boolean(parsed && parsed.units !== 0n);
}

function percentPriceAllowed({ price, side, filters, referencePrice }) {
  const percent = filters.get('PERCENT_PRICE');
  const bySide = filters.get('PERCENT_PRICE_BY_SIDE');
  if (!percent && !bySide) return null;
  if (!referencePrice || !parseDecimal(referencePrice, { positive: true })) return 'PERCENT_PRICE_REFERENCE_UNAVAILABLE';

  const rules = [];
  if (percent) {
    rules.push([percent.multiplierDown, percent.multiplierUp]);
  }
  if (bySide) {
    rules.push(side === 'BUY'
      ? [bySide.bidMultiplierDown, bySide.bidMultiplierUp]
      : [bySide.askMultiplierDown, bySide.askMultiplierUp]);
  }
  for (const [down, up] of rules) {
    if (typeof down !== 'string' || typeof up !== 'string') return 'PERCENT_PRICE_FILTER_INVALID';
    const lower = multiplyDecimal(referencePrice, down);
    const upper = multiplyDecimal(referencePrice, up);
    if (compareDecimal(price, lower) < 0 || compareDecimal(price, upper) > 0) {
      return 'PRICE_PERCENT_FILTER_FAILED';
    }
  }
  return null;
}

export function validateLimitOrder({
  intent,
  symbolInfo,
  bookTicker,
  account,
  tradeSettings,
  quoteAsOf,
  now = Date.now(),
  referencePrice = null,
  openOrders = null,
}) {
  const errors = [];
  if (!intent || !/^[A-Z0-9]{3,20}$/.test(intent.symbol || '') ||
      !['BUY', 'SELL'].includes(intent.side) ||
      intent.orderType !== 'LIMIT' || intent.timeInForce !== 'GTC' ||
      !parseDecimal(intent.price, { positive: true }) ||
      !parseDecimal(intent.quantity, { positive: true })) {
    errors.push('ORDER_PARAMETERS_INVALID');
  }
  if (!symbolInfo || symbolInfo.symbol !== intent?.symbol || symbolInfo.status !== 'TRADING') {
    errors.push('SYMBOL_NOT_TRADING');
  }
  if (!bookTicker || bookTicker.symbol !== intent?.symbol ||
      !parseDecimal(bookTicker.bidPrice, { positive: true }) ||
      !parseDecimal(bookTicker.askPrice, { positive: true })) {
    errors.push('BOOK_TICKER_UNAVAILABLE');
  }
  if (!Number.isFinite(quoteAsOf) || quoteAsOf > now || now - quoteAsOf > 5000) {
    errors.push('QUOTE_STALE');
  }
  if (!tradeSettings || !Number.isInteger(tradeSettings.maxSpreadBps) ||
      tradeSettings.maxSpreadBps < 1 || tradeSettings.maxSpreadBps > 10000 ||
      !parseDecimal(tradeSettings.maxOrderNotional, { positive: true }) ||
      tradeSettings.quoteAsset !== symbolInfo?.quoteAsset ||
      tradeSettings.symbol !== intent?.symbol) {
    errors.push('TRADE_RISK_LIMITS_NOT_CONFIGURED');
  }
  if (!account || account.canTrade !== true ||
      !Array.isArray(account.permissions) || !account.permissions.includes('SPOT')) {
    errors.push('SPOT_TRADING_UNAVAILABLE');
  }

  if (errors.length) return { ok: false, errors };

  const filters = filterMap(symbolInfo);
  const exchangeFilters = new Map((Array.isArray(symbolInfo.exchangeFilters) ? symbolInfo.exchangeFilters : [])
    .filter((item) => item && typeof item.filterType === 'string')
    .map((item) => [item.filterType, item]));
  const maxNumOrdersFilter = filters.get('MAX_NUM_ORDERS');
  const exchangeMaxOrdersFilter = exchangeFilters.get('EXCHANGE_MAX_NUM_ORDERS');
  const maxPositionFilter = filters.get('MAX_POSITION');
  const needsOpenOrders = Boolean(maxNumOrdersFilter || exchangeMaxOrdersFilter || maxPositionFilter);
  if (needsOpenOrders && !Array.isArray(openOrders)) errors.push('OPEN_ORDERS_UNAVAILABLE');
  const activeOrders = Array.isArray(openOrders)
    ? openOrders.filter((order) => order && ['NEW', 'PARTIALLY_FILLED', 'PENDING_NEW', 'PENDING_CANCEL'].includes(order.status))
    : [];
  const symbolOpenOrders = activeOrders.filter((order) => order.symbol === intent.symbol);

  const maxNumOrders = maxNumOrdersFilter ? Number(maxNumOrdersFilter.maxNumOrders) : null;
  if (maxNumOrdersFilter && (!Number.isInteger(maxNumOrders) || maxNumOrders < 1)) {
    errors.push('EXCHANGE_FILTER_INVALID');
  } else if (maxNumOrdersFilter && Array.isArray(openOrders) && symbolOpenOrders.length + 1 > maxNumOrders) {
    errors.push('MAX_NUM_ORDERS_EXCEEDED');
  }

  const exchangeMaxNumOrders = exchangeMaxOrdersFilter ? Number(exchangeMaxOrdersFilter.maxNumOrders) : null;
  if (exchangeMaxOrdersFilter && (!Number.isInteger(exchangeMaxNumOrders) || exchangeMaxNumOrders < 1)) {
    errors.push('EXCHANGE_FILTER_INVALID');
  } else if (exchangeMaxOrdersFilter && Array.isArray(openOrders) && activeOrders.length + 1 > exchangeMaxNumOrders) {
    errors.push('EXCHANGE_MAX_NUM_ORDERS_EXCEEDED');
  }

  let projectedPosition = null;
  const maxPosition = maxPositionFilter?.maxPosition || null;
  if (maxPositionFilter && (!parseDecimal(maxPosition, { positive: true }))) {
    errors.push('EXCHANGE_FILTER_INVALID');
  } else if (maxPositionFilter && intent.side === 'BUY' && Array.isArray(openOrders)) {
    const baseBalance = account.balances?.find((item) => item.asset === symbolInfo.baseAsset);
    const freeBase = baseBalance ? baseBalance.free : '0';
    const lockedBase = baseBalance ? baseBalance.locked : '0';
    if (!parseDecimal(freeBase) || !parseDecimal(lockedBase)) {
      errors.push('BASE_POSITION_UNAVAILABLE');
    } else {
      projectedPosition = addDecimal(freeBase, lockedBase);
      const baseAssetSymbols = new Set(Array.isArray(symbolInfo.baseAssetSymbols)
        ? symbolInfo.baseAssetSymbols : [intent.symbol]);
      for (const openOrder of activeOrders.filter((order) => baseAssetSymbols.has(order.symbol) && order.side === 'BUY')) {
        const remaining = subtractDecimal(openOrder.origQty, openOrder.executedQty);
        if (remaining === null) {
          errors.push('OPEN_ORDERS_UNAVAILABLE');
          break;
        }
        projectedPosition = addDecimal(projectedPosition, remaining);
      }
      if (projectedPosition !== null) {
        projectedPosition = addDecimal(projectedPosition, intent.quantity);
        if (projectedPosition === null) errors.push('BASE_POSITION_UNAVAILABLE');
        else if (compareDecimal(projectedPosition, maxPosition) > 0) errors.push('MAX_POSITION_EXCEEDED');
      }
    }
  }

  const priceFilter = filters.get('PRICE_FILTER');
  const lotFilter = filters.get('LOT_SIZE');
  if (!priceFilter || !lotFilter) errors.push('EXCHANGE_FILTERS_UNAVAILABLE');

  const { price, quantity, symbol, side } = intent;
  if (priceFilter) {
    if (activeLimit(priceFilter.minPrice) && compareDecimal(price, priceFilter.minPrice) < 0) errors.push('PRICE_BELOW_MINIMUM');
    if (activeLimit(priceFilter.maxPrice) && compareDecimal(price, priceFilter.maxPrice) > 0) errors.push('PRICE_ABOVE_MAXIMUM');
    if (activeLimit(priceFilter.tickSize) && !isDecimalMultiple(price, priceFilter.tickSize)) errors.push('PRICE_TICK_SIZE_INVALID');
  }
  if (lotFilter) {
    if (activeLimit(lotFilter.minQty) && compareDecimal(quantity, lotFilter.minQty) < 0) errors.push('QUANTITY_BELOW_MINIMUM');
    if (activeLimit(lotFilter.maxQty) && compareDecimal(quantity, lotFilter.maxQty) > 0) errors.push('QUANTITY_ABOVE_MAXIMUM');
    if (activeLimit(lotFilter.stepSize) && !isDecimalMultiple(quantity, lotFilter.stepSize)) errors.push('QUANTITY_STEP_SIZE_INVALID');
  }

  const notional = multiplyDecimal(price, quantity);
  for (const notionalFilter of [filters.get('MIN_NOTIONAL'), filters.get('NOTIONAL')].filter(Boolean)) {
    if (activeLimit(notionalFilter.minNotional) && compareDecimal(notional, notionalFilter.minNotional) < 0) errors.push('NOTIONAL_BELOW_EXCHANGE_MINIMUM');
    if (activeLimit(notionalFilter.maxNotional) && compareDecimal(notional, notionalFilter.maxNotional) > 0) errors.push('NOTIONAL_ABOVE_EXCHANGE_MAXIMUM');
  }
  if (compareDecimal(notional, tradeSettings.maxOrderNotional) > 0) errors.push('USER_NOTIONAL_CAP_EXCEEDED');

  const spreadBps = spreadBasisPoints(bookTicker.bidPrice, bookTicker.askPrice);
  if (spreadBps === null) errors.push('SPREAD_UNAVAILABLE');
  else if (spreadBps > tradeSettings.maxSpreadBps) errors.push('USER_MAX_SPREAD_EXCEEDED');

  const percentError = percentPriceAllowed({ price, side, filters, referencePrice });
  if (percentError) errors.push(percentError);

  const balanceAsset = side === 'BUY' ? symbolInfo.quoteAsset : symbolInfo.baseAsset;
  const balance = account.balances?.find((item) => item.asset === balanceAsset);
  if (!balance || !parseDecimal(balance.free, { positive: false })) {
    errors.push('REQUIRED_FREE_BALANCE_UNAVAILABLE');
  } else {
    const required = side === 'BUY' ? notional : quantity;
    if (compareDecimal(balance.free, required) < 0) errors.push('INSUFFICIENT_FREE_BALANCE');
  }

  return {
    ok: errors.length === 0,
    errors,
    snapshot: {
      symbol,
      side,
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      price,
      quantity,
      notional,
      quoteAsset: symbolInfo.quoteAsset,
      baseAsset: symbolInfo.baseAsset,
      bidPrice: bookTicker.bidPrice,
      askPrice: bookTicker.askPrice,
      spreadBps,
      maxSpreadBps: tradeSettings.maxSpreadBps,
      maxOrderNotional: tradeSettings.maxOrderNotional,
      balanceAsset,
      freeBalance: balance?.free ?? null,
      quoteAsOf,
      openOrderCount: symbolOpenOrders.length,
      exchangeOpenOrderCount: activeOrders.length,
      maxNumOrders,
      exchangeMaxNumOrders,
      projectedPosition,
      maxPosition,
    },
  };
}
