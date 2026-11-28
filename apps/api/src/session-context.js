import { BinanceGatewayError } from './binance.js';

const TTL = Object.freeze({
  symbolInfo: 5 * 60 * 1000,
  marketQuote: 5 * 1000,
  marketChart: 10 * 1000,
  marketDepth: 10 * 1000,
  account: 15 * 1000,
  fills: 15 * 1000,
  openOrders: 30 * 1000,
});
const MAX_OPEN_ORDERS = 50;
const ZERO = '0';

function safeErrorCode(error) {
  if (error instanceof BinanceGatewayError) return error.code;
  if (typeof error?.code === 'string' && /^[A-Z0-9_]{3,64}$/.test(error.code)) return error.code;
  return 'UPSTREAM_UNAVAILABLE';
}

function requireDecimal(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  }
  return value;
}

function requireSignedDecimal(value) {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  }
  return value;
}

function decimalScale(value) {
  const point = value.indexOf('.');
  return point === -1 ? 0 : value.length - point - 1;
}

function toScaled(value, scale) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * (10n ** BigInt(scale)) +
    BigInt(fraction.padEnd(scale, '0') || '0');
}

function fromScaled(value, scale) {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const factor = 10n ** BigInt(scale);
  const whole = absolute / factor;
  const fraction = String(absolute % factor).padStart(scale, '0').replace(/0+$/, '');
  const formatted = fraction ? String(whole) + '.' + fraction : String(whole);
  return negative ? '-' + formatted : formatted;
}

function compareDecimal(leftValue, rightValue) {
  const left = requireDecimal(leftValue);
  const right = requireDecimal(rightValue);
  const scale = Math.max(decimalScale(left), decimalScale(right));
  const a = toScaled(left, scale);
  const b = toScaled(right, scale);
  return a < b ? -1 : a > b ? 1 : 0;
}

function subtractDecimal(leftValue, rightValue) {
  const left = requireDecimal(leftValue);
  const right = requireDecimal(rightValue);
  const scale = Math.max(decimalScale(left), decimalScale(right));
  return fromScaled(toScaled(left, scale) - toScaled(right, scale), scale);
}

function spreadPercent(bidValue, askValue) {
  const bid = requireDecimal(bidValue);
  const ask = requireDecimal(askValue);
  const scale = Math.max(decimalScale(bid), decimalScale(ask));
  const bidScaled = toScaled(bid, scale);
  const askScaled = toScaled(ask, scale);
  const denominator = bidScaled + askScaled;
  const difference = askScaled - bidScaled;
  if (denominator <= 0n || difference < 0n) return null;
  const precision = 6;
  const scaledPercent = (difference * 200n * (10n ** BigInt(precision))) / denominator;
  return fromScaled(scaledPercent, precision);
}

function normalizeSymbolInfo(info, symbol) {
  if (!info || info.symbol !== symbol || info.status !== 'TRADING' ||
      typeof info.baseAsset !== 'string' || typeof info.quoteAsset !== 'string') {
    throw new BinanceGatewayError('BINANCE_SYMBOL_NOT_TRADING', 422);
  }
  return { symbol, baseAsset: info.baseAsset, quoteAsset: info.quoteAsset };
}

function normalizeTicker(payload) {
  if (!payload || typeof payload !== 'object') throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  return {
    lastPrice: requireDecimal(payload.lastPrice),
    change24hPercent: requireSignedDecimal(payload.priceChangePercent),
    closeTime: Number.isSafeInteger(payload.closeTime) ? payload.closeTime : null,
  };
}

function normalizeBook(payload) {
  if (!payload || typeof payload !== 'object') throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  return {
    bidPrice: requireDecimal(payload.bidPrice),
    bidQuantity: requireDecimal(payload.bidQty),
    askPrice: requireDecimal(payload.askPrice),
    askQuantity: requireDecimal(payload.askQty),
  };
}

function normalizeKlines(rows) {
  if (!Array.isArray(rows)) throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  return rows.slice(-24).map((row) => {
    if (!Array.isArray(row) || row.length < 7 || !Number.isSafeInteger(row[0])) {
      throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
    }
    return {
      time: row[0],
      closeTime: Number.isSafeInteger(row[6]) ? row[6] : null,
      close: requireDecimal(row[4]),
    };
  });
}

function normalizeDepth(payload) {
  if (!payload || !Array.isArray(payload.bids) || !Array.isArray(payload.asks)) {
    throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  }
  const levels = (items) => items.slice(0, 5).map((level) => {
    if (!Array.isArray(level) || level.length < 2) throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
    return { price: requireDecimal(level[0]), quantity: requireDecimal(level[1]) };
  });
  return { bids: levels(payload.bids), asks: levels(payload.asks) };
}

function isNonZero(value) {
  return requireDecimal(value).replaceAll('.', '').replaceAll('0', '').length > 0;
}

function displayAssetCode(asset) {
  return /^[A-Z0-9]{1,20}$/.test(asset) && /[A-Z]/.test(asset)
    ? asset
    : 'UNKNOWN ASSET';
}

function normalizeAccount(payload, symbolInfo) {
  if (!payload || !Array.isArray(payload.balances)) {
    throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  }
  const balances = payload.balances.map((item) => {
    const asset = String(item.asset || '');
    return {
      asset,
      displayAsset: displayAssetCode(asset),
      free: requireDecimal(item.free),
      locked: requireDecimal(item.locked),
    };
  }).filter((item) => item.asset && (isNonZero(item.free) || isNonZero(item.locked)));

  const selected = (asset) => {
    const found = payload.balances.find((item) => item.asset === asset);
    return {
      asset,
      free: found ? requireDecimal(found.free) : ZERO,
      locked: found ? requireDecimal(found.locked) : ZERO,
    };
  };

  return {
    baseAsset: symbolInfo.baseAsset,
    quoteAsset: symbolInfo.quoteAsset,
    base: selected(symbolInfo.baseAsset),
    quote: selected(symbolInfo.quoteAsset),
    balances,
  };
}

function normalizeOpenOrders(rows) {
  if (!Array.isArray(rows)) throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  const orders = rows.slice(0, MAX_OPEN_ORDERS).map((item) => ({
    orderId: String(item.orderId),
    symbol: String(item.symbol || ''),
    side: String(item.side || ''),
    type: String(item.type || ''),
    price: requireDecimal(item.price),
    originalQuantity: requireDecimal(item.origQty),
    executedQuantity: requireDecimal(item.executedQty),
    status: String(item.status || ''),
    time: Number.isSafeInteger(item.time) ? item.time : null,
    updateTime: Number.isSafeInteger(item.updateTime) ? item.updateTime : null,
  }));
  return { orders, totalCount: rows.length, truncated: rows.length > MAX_OPEN_ORDERS };
}

function normalizeFills(rows) {
  if (!Array.isArray(rows)) throw new BinanceGatewayError('BINANCE_INVALID_RESPONSE', 502);
  return rows.slice(-20).map((item) => ({
    tradeId: String(item.id),
    orderId: String(item.orderId),
    symbol: String(item.symbol || ''),
    side: item.isBuyer === true ? 'BUY' : 'SELL',
    price: requireDecimal(item.price),
    quantity: requireDecimal(item.qty),
    quoteQuantity: item.quoteQty == null ? null : requireDecimal(item.quoteQty),
    commission: requireDecimal(item.commission),
    commissionAsset: String(item.commissionAsset || ''),
    time: Number.isSafeInteger(item.time) ? item.time : null,
  }));
}

function aggregateStatus(resources) {
  const statuses = resources.map((resource) => resource.status);
  if (statuses.every((status) => status === 'LIVE')) return 'LIVE';
  if (statuses.every((status) => status === 'OFFLINE')) return 'OFFLINE';
  if (statuses.some((status) => status === 'STALE')) return 'STALE';
  return 'PARTIAL';
}

function aggregateFreshness(resources) {
  const usable = resources.filter((resource) => resource.asOf && Number.isFinite(resource.ageMs));
  if (usable.length === 0) {
    return { status: aggregateStatus(resources), asOf: null, ageMs: null };
  }
  const oldest = usable.reduce((result, item) => item.ageMs > result.ageMs ? item : result);
  return {
    status: aggregateStatus(resources),
    asOf: oldest.asOf,
    ageMs: Math.max(0, ...usable.map((resource) => resource.ageMs)),
  };
}

function resourceView(resource) {
  return { status: resource.status, asOf: resource.asOf, ageMs: resource.ageMs, error: resource.error || null };
}

export class SessionContextService {
  constructor({ binance, store, clock = () => Date.now() }) {
    this.binance = binance;
    this.store = store;
    this.clock = clock;
    this.cache = new Map();
    this.inFlight = new Map();
  }

  pruneCache() {
    if (this.cache.size <= 2000) return;
    const cutoff = this.clock() - 10 * 60 * 1000;
    for (const [key, value] of this.cache) {
      if (value.fetchedAt < cutoff) this.cache.delete(key);
    }
  }

  invalidateTradingData(connectionId) {
    const prefix = connectionId + ':';
    for (const key of new Set([...this.cache.keys(), ...this.inFlight.keys()])) {
      if (key.startsWith(prefix) && /:(account|openOrders|fills)$/.test(key)) {
        this.cache.delete(key);
        this.inFlight.delete(key);
      }
    }
  }

  async loadResource(key, ttlMs, loader) {
    const now = this.clock();
    const cached = this.cache.get(key);
    if (cached && now - cached.fetchedAt < ttlMs) {
      return { ...cached, status: 'LIVE', ageMs: Math.max(0, now - cached.fetchedAt), error: null };
    }
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const request = (async () => {
      try {
        const value = await Promise.resolve().then(loader);
        const fetchedAt = this.clock();
        const entry = { value, fetchedAt, asOf: new Date(fetchedAt).toISOString() };
        if (this.inFlight.get(key) === request) this.cache.set(key, entry);
        return { ...entry, status: 'LIVE', ageMs: 0, error: null };
      } catch (error) {
        const previous = this.cache.get(key);
        if (previous) {
          return {
            ...previous,
            status: 'STALE',
            ageMs: Math.max(0, this.clock() - previous.fetchedAt),
            error: safeErrorCode(error),
          };
        }
        return { value: null, fetchedAt: null, asOf: null, status: 'OFFLINE', ageMs: null, error: safeErrorCode(error) };
      } finally {
        if (this.inFlight.get(key) === request) this.inFlight.delete(key);
        this.pruneCache();
      }
    })();
    this.inFlight.set(key, request);
    return request;
  }

  async getContext({ session, symbol }) {
    if (!session || typeof session.connectionId !== 'string' ||
        !Array.isArray(session.scopes) ||
        !session.scopes.some((scope) => scope === 'session:read' || scope === 'companion:settings:read')) {
      throw new BinanceGatewayError('SESSION_SCOPE_REQUIRED', 403);
    }
    if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
      throw new BinanceGatewayError('BINANCE_SYMBOL_INVALID', 422);
    }

    const prefix = session.connectionId + ':' + symbol + ':';
    const symbolResult = await this.loadResource(prefix + 'symbol', TTL.symbolInfo, async () =>
      normalizeSymbolInfo(await this.binance.getSymbolInfo(symbol), symbol));
    if (!symbolResult.value) {
      throw new BinanceGatewayError(symbolResult.error || 'BINANCE_SYMBOL_UNAVAILABLE', 422);
    }
    const symbolInfo = symbolResult.value;
    const settings = this.store.getCompanionSettings?.(session.connectionId) || { selectedSymbol: symbol, alerts: [] };
    if (settings.selectedSymbol && settings.selectedSymbol !== symbol) {
      throw new BinanceGatewayError('SYMBOL_NOT_SELECTED', 409);
    }

    const credentialState = { promise: null, value: null };
    const withCredentials = async (callback) => {
      if (!credentialState.promise) {
        credentialState.promise = Promise.resolve().then(() =>
          this.store.getConnectionCredentials(session.connectionId)).then((credentials) => {
          if (!credentials) throw new BinanceGatewayError('SESSION_CONNECTION_UNAVAILABLE', 401);
          credentialState.value = credentials;
          return credentials;
        });
      }
      const credentials = await credentialState.promise;
      return callback(credentials.apiKey, credentials.apiSecret);
    };

    let ticker;
    let book;
    let klines;
    let depth;
    let account;
    let openOrders;
    let fills;

    try {
      [ticker, book, klines, depth, account, openOrders, fills] = await Promise.all([
        this.loadResource(prefix + 'ticker', TTL.marketQuote, async () =>
          normalizeTicker(await this.binance.getTicker24hr(symbol))),
        this.loadResource(prefix + 'book', TTL.marketQuote, async () =>
          normalizeBook(await this.binance.getBookTicker(symbol))),
        this.loadResource(prefix + 'klines', TTL.marketChart, async () =>
          normalizeKlines(await this.binance.getKlines(symbol))),
        this.loadResource(prefix + 'depth', TTL.marketDepth, async () =>
          normalizeDepth(await this.binance.getDepth(symbol))),
        this.loadResource(prefix + 'account', TTL.account, async () =>
          withCredentials(async (apiKey, apiSecret) =>
            normalizeAccount(await this.binance.getSpotAccount(apiKey, apiSecret), symbolInfo))),
        this.loadResource(session.connectionId + ':openOrders', TTL.openOrders, async () =>
          withCredentials(async (apiKey, apiSecret) =>
            normalizeOpenOrders(await this.binance.getOpenOrders(apiKey, apiSecret)))),
        this.loadResource(prefix + 'fills', TTL.fills, async () =>
          withCredentials(async (apiKey, apiSecret) =>
            normalizeFills(await this.binance.getMyTrades(symbol, apiKey, apiSecret, 20)))),
      ]);
    } finally {
      if (credentialState.promise) {
        try {
          const credentials = credentialState.value || await credentialState.promise;
          credentials?.apiKey?.fill(0);
          credentials?.apiSecret?.fill(0);
        } catch {
          // Retrieval failed before buffers were returned; nothing to zeroize here.
        }
      }
    }

    const marketStatus = aggregateFreshness([ticker, book, klines, depth]);
    const activityStatus = aggregateFreshness([openOrders, fills]);
    const market = {
      lastPrice: ticker.value?.lastPrice ?? null,
      change24hPercent: ticker.value?.change24hPercent ?? null,
      bid: book.value ? { price: book.value.bidPrice, quantity: book.value.bidQuantity } : null,
      ask: book.value ? { price: book.value.askPrice, quantity: book.value.askQuantity } : null,
      spread: book.value && compareDecimal(book.value.askPrice, book.value.bidPrice) >= 0
        ? subtractDecimal(book.value.askPrice, book.value.bidPrice) : null,
      spreadPercent: book.value ? spreadPercent(book.value.bidPrice, book.value.askPrice) : null,
      sparkline: klines.value || null,
      depth: depth.value || null,
      components: {
        ticker: resourceView(ticker),
        book: resourceView(book),
        sparkline: resourceView(klines),
        depth: resourceView(depth),
      },
    };

    const accountValue = account.value || {
      baseAsset: symbolInfo.baseAsset,
      quoteAsset: symbolInfo.quoteAsset,
      base: null,
      quote: null,
      balances: null,
    };
    const activity = {
      openOrders: openOrders.value?.orders ?? null,
      openOrderCount: openOrders.value?.totalCount ?? null,
      openOrdersTruncated: openOrders.value?.truncated ?? false,
      recentFills: fills.value ?? null,
    };

    return {
      environment: 'SPOT_TESTNET',
      symbol,
      baseAsset: symbolInfo.baseAsset,
      quoteAsset: symbolInfo.quoteAsset,
      asOf: new Date(this.clock()).toISOString(),
      market,
      account: accountValue,
      activity,
      alerts: {
        status: (settings.alerts || []).length ? 'READY' : 'EMPTY',
        rules: (settings.alerts || []).filter((alert) => alert.symbol === symbol),
        activeCount: (settings.alerts || []).filter((alert) => alert.symbol === symbol && alert.enabled).length,
      },
      pnl: { status: 'UNAVAILABLE', value: null, reason: 'BASIS_INCOMPLETE' },
      freshness: {
        market: marketStatus,
        account: resourceView(account),
        activity: activityStatus,
      },
      errors: {
        market: {
          ticker: ticker.error || null,
          book: book.error || null,
          sparkline: klines.error || null,
          depth: depth.error || null,
        },
        account: account.error || null,
        activity: {
          openOrders: openOrders.error || null,
          fills: fills.error || null,
        },
      },
    };
  }
}

export const SESSION_CONTEXT_CACHE_TTL_MS = TTL;
