import { createHmac } from 'node:crypto';

const BASE_ORIGIN = 'https://testnet.binance.vision';
const BASE_URL = BASE_ORIGIN + '/api';
const PROBE_SYMBOL = 'BTCUSDT';
const RECV_WINDOW = '5000';

export class BinanceGatewayError extends Error {
  constructor(code, status = 502) {
    super(code);
    this.name = 'BinanceGatewayError';
    this.code = code;
    this.status = status;
  }
}

function asBuffer(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
}

function decimals(value) {
  const text = String(value);
  const point = text.indexOf('.');
  return point === -1 ? 0 : text.length - point - 1;
}

function toScaled(value, scale) {
  const parts = String(value).split('.');
  const whole = parts[0] || '0';
  const fraction = (parts[1] || '').padEnd(scale, '0').slice(0, scale);
  return BigInt(whole) * (10n ** BigInt(scale)) + BigInt(fraction || '0');
}

function fromScaled(value, scale) {
  const factor = 10n ** BigInt(scale);
  const whole = value / factor;
  const fraction = String(value % factor).padStart(scale, '0').replace(/0+$/, '');
  return fraction ? String(whole) + '.' + fraction : String(whole);
}

export function ceilToStep(value, step) {
  const scale = Math.max(decimals(value), decimals(step));
  const scaledValue = toScaled(value, scale);
  const scaledStep = toScaled(step, scale);
  if (scaledStep <= 0n) throw new Error('Invalid exchange step size.');
  const units = (scaledValue + scaledStep - 1n) / scaledStep;
  return fromScaled(units * scaledStep, scale);
}

function safeBinanceCode(payload) {
  return Number.isInteger(payload?.code) ? payload.code : null;
}

function mapBinanceError(status, payload, stage) {
  const code = safeBinanceCode(payload);
  if (stage === 'trade' && (code === -1006 || code === -1007)) {
    return new BinanceGatewayError('BINANCE_EXECUTION_UNKNOWN', 503);
  }
  if (status === 418 || status === 429) return new BinanceGatewayError('BINANCE_RATE_LIMITED', 429);
  if (status >= 500) return new BinanceGatewayError('BINANCE_UNAVAILABLE', 503);
  if (code === -1121) return new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
  if (status === 401 || status === 403 || code === -2014 || code === -2015 || code === -1022) {
    return new BinanceGatewayError(
      stage === 'trade' ? 'SPOT_TRADE_PERMISSION_REQUIRED' : 'BINANCE_CREDENTIALS_INVALID',
      422,
    );
  }
  if (code === -1021) return new BinanceGatewayError('BINANCE_CLOCK_SKEW', 422);
  return new BinanceGatewayError('BINANCE_VALIDATION_FAILED', 422);
}

export class BinanceSpotTestnetClient {
  constructor({ fetchImpl = fetch, clock = () => Date.now(), timeoutMs = 10_000 } = {}) {
    this.fetchImpl = fetchImpl;
    this.clock = clock;
    this.timeoutMs = timeoutMs;
  }

  async request(path, { method = 'GET', params = new URLSearchParams(), apiKey, secret, signed = false, stage = 'account' } = {}) {
    const readOnlyPaths = new Set([
      '/api/v3/account',
      '/api/v3/time',
      '/api/v3/exchangeInfo',
      '/api/v3/openOrders',
      '/api/v3/myTrades',
      '/api/v3/ticker/24hr',
      '/api/v3/ticker/bookTicker',
      '/api/v3/ticker/price',
      '/api/v3/avgPrice',
      '/api/v3/klines',
      '/api/v3/depth',
    ]);
    const allowedMethod = path === '/api/v3/order/test'
      ? method === 'POST'
      : path === '/api/v3/order'
        ? stage === 'trade' && ['GET', 'POST', 'DELETE'].includes(method)
        : readOnlyPaths.has(path) && method === 'GET';
    if (!allowedMethod) {
      throw new Error('Binance endpoint or method is not in the Spot Testnet allowlist.');
    }

    const query = new URLSearchParams(params);
    const headers = { Accept: 'application/json' };
    let url = BASE_ORIGIN + path;
    let body;

    if (apiKey) headers['X-MBX-APIKEY'] = asBuffer(apiKey).toString('utf8');

    if (signed) {
      if (!apiKey || !secret) throw new Error('Signed Binance request requires credentials.');
      const signature = createHmac('sha256', asBuffer(secret)).update(query.toString(), 'utf8').digest('hex');
      query.append('signature', signature);
    }

    if (method === 'GET') {
      const suffix = query.toString();
      if (suffix) url += '?' + suffix;
    } else {
      body = query.toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }

    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
        cache: 'no-store',
      });
    } catch {
      throw new BinanceGatewayError('BINANCE_NETWORK_UNAVAILABLE', 503);
    }

    let payload = null;
    try {
      const text = await response.text();
      payload = text ? JSON.parse(text) : {};
    } catch {
      throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
    }

    if (!response.ok) throw mapBinanceError(response.status, payload, stage);
    return payload;
  }

  signedParams(entries = []) {
    return new URLSearchParams([
      ...entries,
      ['timestamp', String(this.clock())],
      ['recvWindow', RECV_WINDOW],
    ]);
  }

  async getSpotAccount(apiKey, apiSecret) {
    return this.request('/api/v3/account', {
      params: this.signedParams(), apiKey, secret: apiSecret, signed: true, stage: 'account',
    });
  }

  async getOpenOrders(apiKey, apiSecret) {
    // No symbol parameter: this is intentionally account-wide.
    return this.request('/api/v3/openOrders', {
      params: this.signedParams(), apiKey, secret: apiSecret, signed: true, stage: 'account',
    });
  }

  async getMyTrades(symbol, apiKey, apiSecret, limit = 20) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new BinanceGatewayError('BINANCE_LIMIT_INVALID', 422);
    }
    return this.request('/api/v3/myTrades', {
      params: this.signedParams([['symbol', symbol], ['limit', String(limit)]]),
      apiKey, secret: apiSecret, signed: true, stage: 'account',
    });
  }

  async getSymbolInfo(symbol) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    const info = await this.request('/api/v3/exchangeInfo');
    const match = Array.isArray(info.symbols)
      ? info.symbols.find((item) => item.symbol === symbol)
      : null;
    if (!match || match.status !== 'TRADING') {
      throw new BinanceGatewayError('BINANCE_SYMBOL_NOT_TRADING', 422);
    }
    return {
      ...match,
      exchangeFilters: Array.isArray(info.exchangeFilters) ? info.exchangeFilters : [],
      baseAssetSymbols: Array.isArray(info.symbols)
        ? info.symbols.filter((item) => item.baseAsset === match.baseAsset).map((item) => item.symbol)
        : [match.symbol],
    };
  }

  async getTicker24hr(symbol) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    return this.request('/api/v3/ticker/24hr', {
      params: new URLSearchParams([['symbol', symbol]]),
    });
  }

  async getBookTicker(symbol) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    return this.request('/api/v3/ticker/bookTicker', {
      params: new URLSearchParams([['symbol', symbol]]),
    });
  }

  async getAveragePrice(symbol) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    return this.request('/api/v3/avgPrice', {
      params: new URLSearchParams([['symbol', symbol]]),
    });
  }

  async getTickerPrice(symbol) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    return this.request('/api/v3/ticker/price', {
      params: new URLSearchParams([['symbol', symbol]]),
    });
  }

  async placeLimitOrder({ symbol, side, price, quantity, clientOrderId }, apiKey, apiSecret) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol) ||
        !['BUY', 'SELL'].includes(side) ||
        typeof price !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(price) || Number(price) <= 0 ||
        typeof quantity !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(quantity) || Number(quantity) <= 0 ||
        typeof clientOrderId !== 'string' || !/^[A-Za-z0-9_-]{1,36}$/.test(clientOrderId)) {
      throw new BinanceGatewayError('BINANCE_ORDER_PARAMETERS_INVALID', 422);
    }
    return this.request('/api/v3/order', {
      method: 'POST',
      params: this.signedParams([
        ['symbol', symbol],
        ['side', side],
        ['type', 'LIMIT'],
        ['timeInForce', 'GTC'],
        ['quantity', quantity],
        ['price', price],
        ['newClientOrderId', clientOrderId],
      ]),
      apiKey, secret: apiSecret, signed: true, stage: 'trade',
    });
  }

  async getOrder(symbol, clientOrderId, apiKey, apiSecret, providerOrderId = null) {
    return this.requestOrderById('GET', symbol, clientOrderId, providerOrderId, apiKey, apiSecret);
  }

  async cancelOrder(symbol, clientOrderId, apiKey, apiSecret, providerOrderId = null) {
    return this.requestOrderById('DELETE', symbol, clientOrderId, providerOrderId, apiKey, apiSecret);
  }

  async requestOrderById(method, symbol, clientOrderId, providerOrderId, apiKey, apiSecret) {
    const lookup = providerOrderId == null ? ['origClientOrderId', clientOrderId] : ['orderId', providerOrderId];
    const validId = providerOrderId == null ? /^[A-Za-z0-9_-]{1,36}$/ : /^[1-9]\d{0,18}$/;
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol) ||
        typeof lookup[1] !== 'string' || !validId.test(lookup[1])) {
      throw new BinanceGatewayError('BINANCE_ORDER_LOOKUP_INVALID', 422);
    }
    return this.request('/api/v3/order', {
      method,
      params: this.signedParams([['symbol', symbol], lookup]),
      apiKey, secret: apiSecret, signed: true, stage: 'trade',
    });
  }

  async getKlines(symbol) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    return this.request('/api/v3/klines', {
      params: new URLSearchParams([['symbol', symbol], ['interval', '1m'], ['limit', '24']]),
    });
  }

  async getDepth(symbol) {
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }
    return this.request('/api/v3/depth', {
      params: new URLSearchParams([['symbol', symbol], ['limit', '5']]),
    });
  }

  async verifyConnection(apiKey, apiSecret) {
    const accountParams = new URLSearchParams([
      ['timestamp', String(this.clock())],
      ['recvWindow', RECV_WINDOW],
    ]);

    const account = await this.request('/api/v3/account', {
      method: 'GET',
      params: accountParams,
      apiKey,
      secret: apiSecret,
      signed: true,
      stage: 'account',
    });

    const permissions = Array.isArray(account.permissions) ? account.permissions : [];
    if (!permissions.includes('SPOT')) {
      throw new BinanceGatewayError('SPOT_PERMISSION_REQUIRED', 422);
    }
    if (account.canTrade !== true) {
      throw new BinanceGatewayError('ACCOUNT_SPOT_TRADING_DISABLED', 422);
    }

    await this.verifyTradePermission(apiKey, apiSecret);

    return {
      uid: account.uid == null ? null : String(account.uid),
      permissions: ['SPOT'],
      canTrade: true,
      tradePermissionVerified: true,
    };
  }

  async verifyTradePermission(apiKey, apiSecret) {
    const info = await this.request('/api/v3/exchangeInfo', {
      params: new URLSearchParams([['symbol', PROBE_SYMBOL]]),
    });
    const symbol = Array.isArray(info.symbols)
      ? info.symbols.find((item) => item.symbol === PROBE_SYMBOL)
      : null;
    if (!symbol || symbol.status !== 'TRADING') {
      throw new BinanceGatewayError('SPOT_PERMISSION_PROBE_UNAVAILABLE', 422);
    }

    const filters = new Map((symbol.filters || []).map((filter) => [filter.filterType, filter]));
    const priceFilter = filters.get('PRICE_FILTER');
    const lotFilter = filters.get('LOT_SIZE');
    const notionalFilter = filters.get('NOTIONAL') || filters.get('MIN_NOTIONAL');
    if (!priceFilter?.tickSize || !lotFilter?.stepSize || !lotFilter?.minQty) {
      throw new BinanceGatewayError('SPOT_PERMISSION_PROBE_UNAVAILABLE', 422);
    }

    const book = await this.request('/api/v3/ticker/bookTicker', {
      params: new URLSearchParams([['symbol', PROBE_SYMBOL]]),
    });
    if (!book.askPrice || !Number.isFinite(Number(book.askPrice)) || Number(book.askPrice) <= 0) {
      throw new BinanceGatewayError('SPOT_PERMISSION_PROBE_UNAVAILABLE', 422);
    }

    const price = ceilToStep(book.askPrice, priceFilter.tickSize);
    const minNotional = Number(notionalFilter?.minNotional || 0);
    const targetQuantity = minNotional > 0
      ? ((minNotional * 1.1) / Number(price)).toFixed(12)
      : lotFilter.minQty;
    const quantity = ceilToStep(
      Math.max(Number(lotFilter.minQty), Number(targetQuantity)).toFixed(12),
      lotFilter.stepSize,
    );

    if (Number(quantity) > Number(lotFilter.maxQty)) {
      throw new BinanceGatewayError('SPOT_PERMISSION_PROBE_UNAVAILABLE', 422);
    }
    if (priceFilter.maxPrice && Number(price) > Number(priceFilter.maxPrice)) {
      throw new BinanceGatewayError('SPOT_PERMISSION_PROBE_UNAVAILABLE', 422);
    }

    const params = new URLSearchParams([
      ['symbol', PROBE_SYMBOL],
      ['side', 'BUY'],
      ['type', 'LIMIT'],
      ['timeInForce', 'GTC'],
      ['quantity', quantity],
      ['price', price],
      ['timestamp', String(this.clock())],
      ['recvWindow', RECV_WINDOW],
    ]);

    await this.request('/api/v3/order/test', {
      method: 'POST',
      params,
      apiKey,
      secret: apiSecret,
      signed: true,
      stage: 'trade',
    });
  }
}

export const BINANCE_SPOT_TESTNET_BASE_URL = BASE_URL;
