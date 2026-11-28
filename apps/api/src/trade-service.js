import { BinanceGatewayError } from './binance.js';
import { sha256 } from './crypto.js';
import { validateLimitOrder } from './trade-risk.js';

const TERMINAL_ORDER_STATES = new Set(['FILLED', 'CANCELED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'REJECTED']);

function snapshotMatches(preview, current) {
  const oldMarket = preview.marketSnapshot || {};
  const newMarket = current.marketSnapshot || {};
  const oldAccount = preview.accountSnapshot || {};
  const newAccount = current.accountSnapshot || {};
  const oldRisk = preview.riskSnapshot || {};
  const newRisk = current.riskSnapshot || {};
  return oldMarket.bidPrice === newMarket.bidPrice &&
    oldMarket.askPrice === newMarket.askPrice &&
    oldAccount.balanceAsset === newAccount.balanceAsset &&
    oldAccount.freeBalance === newAccount.freeBalance &&
    preview.exchangeInfoHash === current.exchangeInfoHash &&
    oldRisk.maxSpreadBps === newRisk.maxSpreadBps &&
    // Old previews carried the custom cap; the new snapshot omits it, forcing a fresh G2 review.
    oldRisk.maxOrderNotional === newRisk.maxOrderNotional &&
    oldRisk.spreadBps === newRisk.spreadBps &&
    oldRisk.notional === newRisk.notional &&
    oldRisk.openOrdersHash === newRisk.openOrdersHash &&
    oldRisk.openOrderCount === newRisk.openOrderCount &&
    oldRisk.exchangeOpenOrderCount === newRisk.exchangeOpenOrderCount &&
    oldRisk.projectedPosition === newRisk.projectedPosition;
}

export class TradeExecutionService {
  constructor({ store, tradeStore, binance, clock = () => Date.now() }) {
    this.store = store;
    this.tradeStore = tradeStore;
    this.binance = binance;
    this.clock = clock;
  }

  async loadSnapshot(capability, intent, credentials) {
    const symbolInfo = await this.binance.getSymbolInfo(intent.symbol);
    const symbolFilters = Array.isArray(symbolInfo.filters) ? symbolInfo.filters : [];
    const exchangeFilters = Array.isArray(symbolInfo.exchangeFilters) ? symbolInfo.exchangeFilters : [];
    const needsOpenOrders = symbolFilters.some((filter) =>
      ['MAX_NUM_ORDERS', 'MAX_POSITION'].includes(filter.filterType)) ||
      exchangeFilters.some((filter) => filter.filterType === 'EXCHANGE_MAX_NUM_ORDERS');
    const [bookResult, account, openOrders] = await Promise.all([
      this.binance.getBookTicker(intent.symbol).then((value) => ({ value, asOf: this.clock() })),
      this.binance.getSpotAccount(credentials.apiKey, credentials.apiSecret),
      needsOpenOrders
        ? this.binance.getOpenOrders(credentials.apiKey, credentials.apiSecret)
        : Promise.resolve([]),
    ]);
    const filters = symbolFilters;
    const percentFilters = filters.filter((filter) =>
      filter.filterType === 'PERCENT_PRICE' || filter.filterType === 'PERCENT_PRICE_BY_SIDE');
    let referencePrice = null;
    if (percentFilters.length) {
      const minutes = [...new Set(percentFilters.map((filter) => Number(filter.avgPriceMins)))];
      if (minutes.length !== 1 || !Number.isInteger(minutes[0]) || minutes[0] < 0) {
        return { ok: false, errors: ['PERCENT_PRICE_REFERENCE_UNAVAILABLE'] };
      }
      if (minutes[0] === 0) {
        const latest = await this.binance.getTickerPrice(intent.symbol);
        referencePrice = latest.price;
      } else {
        const average = await this.binance.getAveragePrice(intent.symbol);
        if (Number(average.mins) !== minutes[0]) {
          return { ok: false, errors: ['PERCENT_PRICE_REFERENCE_UNAVAILABLE'] };
        }
        referencePrice = average.price;
      }
    }

    const tradeSettings = this.tradeStore.getTradeSettings(
      capability.ownerUserId, capability.connectionId, intent.symbol,
    );
    const risk = validateLimitOrder({
      intent: {
        symbol: intent.symbol,
        side: intent.side,
        orderType: intent.orderType,
        timeInForce: intent.timeInForce,
        price: intent.price,
        quantity: intent.quantity,
      },
      symbolInfo,
      bookTicker: bookResult.value,
      account,
      tradeSettings,
      quoteAsOf: bookResult.asOf,
      now: this.clock(),
      referencePrice,
      openOrders: Array.isArray(openOrders) ? openOrders : null,
    });
    if (!risk.ok) return { ok: false, errors: risk.errors, risk };
    const openOrderFingerprint = Array.isArray(openOrders)
      ? openOrders.map((order) => ({
          symbol: order.symbol, orderId: order.orderId, clientOrderId: order.clientOrderId,
          side: order.side, status: order.status, origQty: order.origQty, executedQty: order.executedQty,
        })).sort((left, right) => String(left.symbol).localeCompare(String(right.symbol)) ||
          String(left.orderId).localeCompare(String(right.orderId)))
      : null;
    const openOrdersHash = sha256(JSON.stringify(openOrderFingerprint));

    return {
      ok: true,
      exchangeInfoHash: sha256(JSON.stringify(symbolInfo)),
      openOrdersHash,
      marketSnapshot: risk.snapshot,
      accountSnapshot: {
        balanceAsset: risk.snapshot.balanceAsset,
        freeBalance: risk.snapshot.freeBalance,
        canTrade: account.canTrade === true,
        permissions: account.permissions,
        asOf: new Date(this.clock()).toISOString(),
      },
      riskSnapshot: {
        notional: risk.snapshot.notional,
        spreadBps: risk.snapshot.spreadBps,
        maxSpreadBps: risk.snapshot.maxSpreadBps,
        quoteAsset: risk.snapshot.quoteAsset,
        openOrdersHash,
        openOrderCount: risk.snapshot.openOrderCount,
        exchangeOpenOrderCount: risk.snapshot.exchangeOpenOrderCount,
        maxNumOrders: risk.snapshot.maxNumOrders,
        exchangeMaxNumOrders: risk.snapshot.exchangeMaxNumOrders,
        projectedPosition: risk.snapshot.projectedPosition,
        maxPosition: risk.snapshot.maxPosition,
      },
    };
  }

  async createPreview(capability, intentId) {
    if (!capability?.scopes?.includes('trade:preview')) {
      return { ok: false, reason: 'TRADE_SCOPE_REQUIRED' };
    }
    const intent = this.tradeStore.getCurrentTradeIntent(capability);
    if (!intent || intent.intentId !== intentId) {
      return { ok: false, reason: 'TRADE_INTENT_NOT_FOUND' };
    }
    const credentials = this.store.getConnectionCredentials(capability.connectionId);
    if (!credentials) return { ok: false, reason: 'BINANCE_CONNECTION_UNAVAILABLE' };
    try {
      const snapshot = await this.loadSnapshot(capability, intent, credentials);
      if (!snapshot.ok) return { ok: false, reason: 'TRADE_RISK_CHECK_FAILED', errors: snapshot.errors };
      return this.tradeStore.createTradePreview(capability, intentId, {
        canonicalOrder: {
          symbol: intent.symbol,
          side: intent.side,
          orderType: 'LIMIT',
          timeInForce: 'GTC',
          price: intent.price,
          quantity: intent.quantity,
        },
        marketSnapshot: snapshot.marketSnapshot,
        accountSnapshot: snapshot.accountSnapshot,
        exchangeInfoHash: snapshot.exchangeInfoHash,
        riskSnapshot: snapshot.riskSnapshot,
      });
    } finally {
      credentials.apiKey.fill(0);
      credentials.apiSecret.fill(0);
    }
  }

  async confirm(capability, { previewId, confirmationToken, idempotencyKey }) {
    if (!capability?.scopes?.includes('trade:confirm')) {
      return { ok: false, reason: 'TRADE_SCOPE_REQUIRED' };
    }
    const duplicate = this.tradeStore.getIdempotentOrder(capability, previewId, idempotencyKey);
    if (duplicate) return duplicate;
    const preview = this.tradeStore.getTradePreview(capability, previewId);
    if (!preview) return { ok: false, reason: 'TRADE_PREVIEW_NOT_FOUND' };
    if (preview.status !== 'AWAITING_G2_CONFIRMATION') {
      return { ok: false, reason: 'TRADE_PREVIEW_ALREADY_USED' };
    }
    if (Date.parse(preview.expiresAt) <= this.clock()) {
      this.tradeStore.invalidateTradePreview(capability, previewId, 'PREVIEW_EXPIRED');
      return { ok: false, reason: 'TRADE_PREVIEW_EXPIRED' };
    }
    const intent = this.tradeStore.getTradeIntentById(
      capability.ownerUserId, capability.connectionId, preview.intentId,
    );
    if (!intent || intent.pairedDeviceId !== capability.pairedDeviceId) {
      return { ok: false, reason: 'TRADE_INTENT_NOT_FOUND' };
    }

    const credentials = this.store.getConnectionCredentials(capability.connectionId);
    if (!credentials) return { ok: false, reason: 'BINANCE_CONNECTION_UNAVAILABLE' };
    try {
      const snapshot = await this.loadSnapshot(capability, intent, credentials);
      if (!snapshot.ok) {
        this.tradeStore.invalidateTradePreview(capability, previewId, snapshot.errors.join(','));
        return { ok: false, reason: 'TRADE_PREVIEW_INVALIDATED', errors: snapshot.errors };
      }
      if (!snapshotMatches(preview, snapshot)) {
        this.tradeStore.invalidateTradePreview(capability, previewId, 'MARKET_ACCOUNT_OR_RISK_STATE_CHANGED');
        return { ok: false, reason: 'TRADE_PREVIEW_INVALIDATED' };
      }

      const consumed = this.tradeStore.beginOrderSubmission(capability, {
        previewId,
        confirmationToken,
        idempotencyKey,
      });
      if (!consumed.ok) return consumed;
      if (consumed.duplicate) return consumed;

      try {
        const providerOrder = await this.binance.placeLimitOrder({
          symbol: consumed.order.symbol,
          side: consumed.order.side,
          price: consumed.order.price,
          quantity: consumed.order.originalQuantity,
          clientOrderId: consumed.order.clientOrderId,
        }, credentials.apiKey, credentials.apiSecret);
        if (!providerOrder || providerOrder.orderId == null || typeof providerOrder.status !== 'string') {
          return { ok: true, order: this.tradeStore.markOrderUnknown(consumed.order.orderId, 'BINANCE_RESPONSE_INCOMPLETE') };
        }
        let order = this.tradeStore.updateOrderFromProvider(consumed.order.orderId, providerOrder);
        if (!order) {
          return { ok: true, order: this.tradeStore.markOrderUnknown(consumed.order.orderId, 'BINANCE_RESPONSE_INVALID') };
        }
        try {
          const reconciled = await this.binance.getOrder(
            order.symbol, order.clientOrderId, credentials.apiKey, credentials.apiSecret, order.providerOrderId,
          );
          order = this.tradeStore.updateOrderFromProvider(order.orderId, reconciled) || order;
        } catch {
          // A successful POST response remains provider evidence; a failed follow-up GET is not a reason to resubmit.
        }
        return { ok: true, order };
      } catch (error) {
        if (error instanceof BinanceGatewayError && error.status < 500 &&
            !['BINANCE_NETWORK_UNAVAILABLE', 'BINANCE_INVALID_RESPONSE'].includes(error.code)) {
          return { ok: true, order: this.tradeStore.markOrderRejected(consumed.order.orderId, error.code) };
        }
        return { ok: true, order: this.tradeStore.markOrderUnknown(consumed.order.orderId, error.code || 'PROVIDER_OUTCOME_UNKNOWN') };
      }
    } finally {
      credentials.apiKey.fill(0);
      credentials.apiSecret.fill(0);
    }
  }

  async reconcile(capability, orderId) {
    const existing = this.tradeStore.getOwnedOrder(capability, orderId);
    if (!existing) return { ok: false, reason: 'ORDER_NOT_FOUND' };
    const credentials = this.store.getConnectionCredentials(capability.connectionId);
    if (!credentials) return { ok: false, reason: 'BINANCE_CONNECTION_UNAVAILABLE' };
    try {
      try {
        const providerOrder = await this.binance.getOrder(
          existing.symbol, existing.clientOrderId, credentials.apiKey, credentials.apiSecret, existing.providerOrderId,
        );
        const order = this.tradeStore.updateOrderFromProvider(orderId, providerOrder);
        return order
          ? { ok: true, order }
          : { ok: true, order: existing, reconciliation: 'PENDING_PROVIDER_RESPONSE' };
      } catch {
        return { ok: true, order: existing, reconciliation: 'PENDING_PROVIDER_RESPONSE' };
      }
    } finally {
      credentials.apiKey.fill(0);
      credentials.apiSecret.fill(0);
    }
  }

  async cancel(capability, orderId) {
    if (!capability?.scopes?.includes('trade:cancel')) return { ok: false, reason: 'TRADE_SCOPE_REQUIRED' };
    const existing = this.tradeStore.getOwnedOrder(capability, orderId);
    if (!existing) return { ok: false, reason: 'ORDER_NOT_FOUND' };
    if (TERMINAL_ORDER_STATES.has(existing.status)) {
      return { ok: true, order: existing };
    }
    const credentials = this.store.getConnectionCredentials(capability.connectionId);
    if (!credentials) return { ok: false, reason: 'BINANCE_CONNECTION_UNAVAILABLE' };
    try {
      const pending = this.tradeStore.markCancelRequested(orderId);
      if (!pending) {
        return { ok: true, order: this.tradeStore.getOwnedOrder(capability, orderId) };
      }
      let receipt = null;
      let cancelError = null;
      try {
        const response = await this.binance.cancelOrder(
          pending.symbol, pending.clientOrderId, credentials.apiKey, credentials.apiSecret, pending.providerOrderId,
        );
        if (TERMINAL_ORDER_STATES.has(response?.status)) {
          receipt = this.tradeStore.updateOrderFromProvider(orderId, response);
        }
      } catch (error) {
        cancelError = error;
      }

      try {
        const reconciled = await this.binance.getOrder(
          pending.symbol, pending.clientOrderId, credentials.apiKey, credentials.apiSecret,
          receipt?.providerOrderId || pending.providerOrderId,
        );
        const definitivelyRejected = cancelError instanceof BinanceGatewayError && cancelError.status < 500;
        if (TERMINAL_ORDER_STATES.has(reconciled?.status) || definitivelyRejected) {
          const order = this.tradeStore.updateOrderFromProvider(orderId, reconciled, {
            resolveRejectedCancel: definitivelyRejected,
          });
          if (order) return { ok: true, order };
        }
      } catch {
        // A valid terminal cancellation receipt still establishes the provider result.
      }
      return { ok: true, order: receipt || this.tradeStore.markCancelUnknown(orderId, cancelError?.code) };
    } finally {
      credentials.apiKey.fill(0);
      credentials.apiSecret.fill(0);
    }
  }
}
