import {
  ImageContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  RebuildPageContainer,
  TextContainerProperty,
} from '@evenrealities/even_hub_sdk';

export const SCREEN_ORDER = ['SESSION', 'MARKET', 'ACCOUNT', 'ACTIVITY', 'ALERTS', 'TRADE', 'SIGNALS', 'SIGNAL_DETAIL'];

const SCREEN_LABELS = {
  SESSION: 'SESSION PULSE',
  MARKET: 'MARKET',
  ACCOUNT: 'ACCOUNT',
  ACTIVITY: 'ACTIVITY',
  ALERTS: 'ALERTS',
  TRADE: 'TRADE CONTROL',
  SIGNALS: 'TELEGRAM SIGNALS',
  SIGNAL_DETAIL: 'SIGNAL DETAIL',
};

const MENU = new MenuContainerProperty({
  menuItems: [
    new MenuItemProperty({ itemID: 1, itemName: 'Session Pulse' }),
    new MenuItemProperty({ itemID: 2, itemName: 'Market' }),
    new MenuItemProperty({ itemID: 3, itemName: 'Account' }),
    new MenuItemProperty({ itemID: 4, itemName: 'Activity' }),
    new MenuItemProperty({ itemID: 5, itemName: 'Alerts' }),
    new MenuItemProperty({ itemID: 6, itemName: 'Trade' }),
    new MenuItemProperty({ itemID: 7, itemName: 'Signals' }),
    new MenuItemProperty({ itemID: 8, itemName: 'Signal Detail' }),
  ],
});

function addText(textObject, id, name, x, y, width, height, content, brightness = 3, capture = false) {
  textObject.push(new TextContainerProperty({
    xPosition: x,
    yPosition: y,
    width,
    height,
    containerID: id,
    containerName: name,
    content: String(content ?? ''),
    textColor: brightness,
    borderWidth: 0,
    borderColor: 0,
    borderRadius: 0,
    paddingLength: 0,
    isEventCapture: capture ? 1 : 0,
  }));
}

function symbolHeader(screen, context, index) {
  const symbol = context?.symbol || context?.selectedSymbol || 'BTCUSDT';
  return 'ESVANE | ' + SCREEN_LABELS[screen] + ' | ' + symbol + ' | SPOT TESTNET | ' + index + '/' + SCREEN_ORDER.length;
}

function percent(value) {
  if (typeof value !== 'string') return '--';
  return (value.startsWith('-') ? '' : '+') + value + '%';
}

function age(resource) {
  if (!resource || !Number.isFinite(resource.ageMs)) return '--';
  return Math.max(0, Math.floor(resource.ageMs / 1000)) + 's';
}

function freshness(context) {
  if (!context) return 'OFFLINE | NO SESSION CONTEXT';
  if (context.fixture === true) return 'SIMULATED DATA | SAMPLE ONLY | NOT LIVE';
  const market = context.freshness?.market;
  const account = context.freshness?.account;
  const activity = context.freshness?.activity;
  const state = (resource, maxAgeMs) => {
    if (!resource || resource.status === 'OFFLINE' || !resource.asOf || !Number.isFinite(resource.ageMs)) return 'OFFLINE';
    if (resource.status === 'PARTIAL') return 'PARTIAL';
    if (resource.status === 'STALE' || resource.ageMs > maxAgeMs) return 'STALE';
    return 'LIVE';
  };
  return 'MKT ' + state(market, 5000) + ' ' + age(market) +
    ' | ACC ' + state(account, 30000) + ' ' + age(account) +
    ' | ACT ' + state(activity, 30000) + ' ' + age(activity);
}

function quantity(value) {
  return typeof value === 'string' ? value : '--';
}

function compactDecimal(value) {
  return quantity(value).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
}

function balanceLine(balance, format = quantity) {
  if (!balance) return 'ACCOUNT DATA UNAVAILABLE';
  return balance.asset + ' FREE ' + format(balance.free) + ' LOCKED ' + format(balance.locked);
}

function activityCount(context) {
  const orders = context?.activity?.openOrderCount;
  const fills = Array.isArray(context?.activity?.recentFills) ? context.activity.recentFills.length : null;
  const alerts = context?.alerts?.activeCount;
  return 'ORDERS ' + (orders == null ? '--' : orders) +
    ' | FILLS ' + (fills == null ? '--' : fills) +
    ' | ALERTS ' + (alerts == null ? '--' : alerts);
}

function signalAge(signal) {
  const timestamp = Date.parse(signal?.messageTimestamp || '');
  if (!Number.isFinite(timestamp)) return 'TIME UNKNOWN';
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 60) return seconds + 's AGO';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm AGO';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h AGO';
  return Math.floor(seconds / 86400) + 'd AGO';
}

function signalStatus(signal) {
  if (signal?.isSponsored) return 'SPONSORED · NOT PARSED';
  return String(signal?.status || 'NEEDS REVIEW').replaceAll('_', ' ');
}

function signalSummaryLine(signal, index) {
  const status = signal.isSponsored ? 'SPONSORED'
    : signal.status === 'READY_FOR_ORDER_DRAFT' ? 'DRAFT READY' : signalStatus(signal);
  return (index + 1) + ' ' + (signal.symbol || 'UNPARSED') + ' ' +
    (signal.side || '--') + ' ' + (signal.entryPrice || '--') + ' ' +
    status.slice(0, 13);
}

function signalExcerpt(signal, max = 110) {
  if (signal?.sourceViewRequired) return 'OPEN CHANNEL IN PHONE COMPANION';
  const value = typeof signal?.excerpt === 'string' ? signal.excerpt : '';
  if (!value) return 'NO SOURCE EXCERPT RETAINED';
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}
function orderLine(order) {
  return 'O ' + order.symbol + ' ' + order.side + ' ' + quantity(order.price) +
    ' x ' + quantity(order.originalQuantity) + ' ' + order.status;
}

function fillLine(fill) {
  return 'F ' + fill.symbol + ' ' + fill.side + ' ' + quantity(fill.quantity) + ' @ ' + quantity(fill.price);
}

function ruleLine(rule, state) {
  const status = state?.triggered ? 'TRIGGERED' : !rule.enabled ? 'OFF' :
    state?.armed === false ? 'CURRENTLY ' + (rule.direction === 'ABOVE' ? 'ABOVE' : 'BELOW') : 'ARMED';
  return rule.direction + ' ' + rule.targetPrice + ' ' + status;
}

function menuIndex(screen) {
  return SCREEN_ORDER.indexOf(screen) + 1;
}

export function buildSparklineData(samples, width = 210, height = 52) {
  const pixels = new Uint8Array(width * height);
  for (let x = 0; x < width; x += 1) pixels[(height - 2) * width + x] = 24;
  if (!Array.isArray(samples) || samples.length === 0) return Array.from(pixels);

  const values = samples.map((sample) => Number(sample.close)).filter(Number.isFinite);
  if (values.length === 0) return Array.from(pixels);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const range = high - low || 1;
  const points = values.map((value, index) => ({
    x: Math.round(index * (width - 1) / Math.max(1, values.length - 1)),
    y: Math.max(2, Math.min(height - 4, Math.round((height - 4) - ((value - low) / range) * (height - 7)))),
  }));

  const setPixel = (x, y, value = 220) => {
    if (x >= 0 && x < width && y >= 0 && y < height) pixels[y * width + x] = value;
  };
  const drawLine = (start, end) => {
    let x = start.x;
    let y = start.y;
    const dx = Math.abs(end.x - x);
    const sx = x < end.x ? 1 : -1;
    const dy = -Math.abs(end.y - y);
    const sy = y < end.y ? 1 : -1;
    let error = dx + dy;
    while (true) {
      setPixel(x, y, 220);
      if (x === end.x && y === end.y) break;
      const twice = 2 * error;
      if (twice >= dy) { error += dy; x += sx; }
      if (twice <= dx) { error += dx; y += sy; }
    }
  };

  if (points.length === 1) {
    setPixel(points[0].x, points[0].y, 255);
  } else {
    for (let index = 1; index < points.length; index += 1) drawLine(points[index - 1], points[index]);
    setPixel(points[points.length - 1].x, points[points.length - 1].y, 255);
  }
  return Array.from(pixels);
}

export function buildScreenPage(screen, context, viewState = {}) {
  const textObject = [];
  const imageObject = [];
  const index = menuIndex(screen);
  const market = context?.market;
  const account = context?.account;
  const activity = context?.activity;
  const sparkline = market?.sparkline || [];

  if (screen === 'SESSION') {
    addText(textObject, 1, 'header', 12, 2, 552, 28, symbolHeader(screen, context, index), 4);
    addText(textObject, 2, 'price', 12, 30, 320, 29, compactDecimal(market?.lastPrice), 4);
    const change = market?.change24hPercent;
    addText(textObject, 3, 'change', 12, 59, 320, 29,
      percent(typeof change === 'string' ? compactDecimal(change) : null) + ' 24H', 3);
    if (viewState.hideSparkline !== true) imageObject.push(new ImageContainerProperty({
      xPosition: 354, yPosition: 34, width: 210, height: 52,
      containerID: 9, containerName: 'sparkline',
    }));
    addText(textObject, 4, 'quotes', 12, 88, 552, 50,
      'BID ' + compactDecimal(market?.bid?.price) + '  ASK ' + compactDecimal(market?.ask?.price) +
      '\nSPREAD ' + compactDecimal(market?.spread) + ' / ' + compactDecimal(market?.spreadPercent) + '%', 3);
    addText(textObject, 5, 'balances', 12, 138, 552, 50,
      balanceLine(account?.base, compactDecimal) + '\n' + balanceLine(account?.quote, compactDecimal), 3);
    addText(textObject, 6, 'activity', 12, 188, 552, 24, activityCount(context), 4);
    addText(textObject, 7, 'pnl', 12, 212, 552, 24, 'PNL N/A - BASIS INCOMPLETE', 1);
    addText(textObject, 8, 'footer', 12, 236, 552, 52,
      (viewState.alertBanner
        ? viewState.alertBanner + '\n' + freshness(context)
        : freshness(context) + '\nTAP NEXT | DOUBLE-TAP EXIT | MENU VIEWS'), 3, true);
  } else if (screen === 'MARKET') {
    addText(textObject, 1, 'header', 12, 2, 552, 28, symbolHeader(screen, context, index), 4);
    addText(textObject, 2, 'price', 12, 30, 320, 29, compactDecimal(market?.lastPrice), 4);
    const change = market?.change24hPercent;
    addText(textObject, 3, 'change', 12, 59, 320, 29,
      percent(typeof change === 'string' ? compactDecimal(change) : null) + ' 24H', 3);
    if (viewState.hideSparkline !== true) imageObject.push(new ImageContainerProperty({
      xPosition: 354, yPosition: 34, width: 210, height: 52,
      containerID: 9, containerName: 'sparkline',
    }));
    addText(textObject, 4, 'quotes', 12, 88, 552, 51,
      'BID ' + compactDecimal(market?.bid?.price) + '  ASK ' + compactDecimal(market?.ask?.price) +
      '\nSPREAD ' + compactDecimal(market?.spread) + ' / ' + compactDecimal(market?.spreadPercent) + '%', 3);
    const asks = market?.depth?.asks || [];
    const bids = market?.depth?.bids || [];
    const depthCount = Math.max(asks.length, bids.length);
    const depthOffset = Math.max(0, Math.min(viewState.depthOffset || 0, Math.max(0, depthCount - 3)));
    const askRows = asks.slice(depthOffset, depthOffset + 3).map((level) =>
      'ASK ' + level.price + ' x ' + level.quantity);
    const bidRows = bids.slice(depthOffset, depthOffset + 3).map((level) =>
      'BID ' + level.price + ' x ' + level.quantity);
    addText(textObject, 5, 'asks', 12, 139, 270, 81,
      askRows.length ? askRows.join('\n') : 'ASK BOOK OFFLINE', 3, true);
    addText(textObject, 6, 'bids', 294, 139, 270, 81,
      bidRows.length ? bidRows.join('\n') : 'BID BOOK OFFLINE', 3);
    addText(textObject, 7, 'footer', 12, 220, 552, 58,
      freshness(context) + '\nSCROLL LEVELS | TAP NEXT VIEW', 3);
  } else if (screen === 'ACCOUNT') {
    addText(textObject, 1, 'header', 12, 6, 552, 24, symbolHeader(screen, context, index), 4);
    addText(textObject, 2, 'base', 12, 37, 552, 24, balanceLine(account?.base), 4);
    addText(textObject, 3, 'quote', 12, 63, 552, 24, balanceLine(account?.quote), 4);
    const balances = Array.isArray(account?.balances) ? account.balances : [];
    const otherBalances = balances.filter((balance) =>
      balance.asset !== context?.baseAsset && balance.asset !== context?.quoteAsset);
    addText(textObject, 4, 'holdings-header', 12, 93, 552, 22,
      'OTHER SPOT ASSETS ' + otherBalances.length + ' | FREE / LOCKED', 3);
    const offset = Math.max(0, Math.min(viewState.accountOffset || 0, Math.max(0, otherBalances.length - 3)));
    const rows = otherBalances.slice(offset, offset + 3).map((balance) => {
      const asset = typeof balance.asset === 'string' ? balance.asset : '';
      const validAssetCode = /^[A-Z0-9]{1,20}$/.test(asset) && /[A-Z]/.test(asset);
      const assetLabel = validAssetCode ? (balance.displayAsset || asset) : 'UNKNOWN ASSET';
      return assetLabel + ' FREE ' + balance.free + ' LOCKED ' + balance.locked;
    });
    addText(textObject, 5, 'holdings', 12, 118, 552, 70,
      rows.length ? rows.join('\n') : account?.balances === null ? 'ACCOUNT DATA OFFLINE' : 'NO OTHER NON-ZERO HOLDINGS', 3, true);
    addText(textObject, 6, 'pnl', 12, 192, 552, 18, 'PNL N/A - BASIS INCOMPLETE', 1);
    addText(textObject, 7, 'footer', 12, 214, 552, 64,
      freshness(context) + '\n' + (otherBalances.length > 3 ? 'SCROLL HOLDINGS' : 'ALL HOLDINGS VISIBLE'), 3);
  } else if (screen === 'ACTIVITY') {
    addText(textObject, 1, 'header', 12, 6, 552, 24, symbolHeader(screen, context, index), 4);
    addText(textObject, 2, 'activity-counts', 12, 35, 552, 24,
      'OPEN ORDERS ' + (activity?.openOrderCount ?? '--') + ' | RECENT FILLS ' +
      (Array.isArray(activity?.recentFills) ? activity.recentFills.length : '--'), 4);
    const rows = [
      ...(Array.isArray(activity?.openOrders) ? activity.openOrders.map(orderLine) : []),
      ...(Array.isArray(activity?.recentFills) ? activity.recentFills.map(fillLine) : []),
    ];
    const offset = Math.max(0, Math.min(viewState.activityOffset || 0, Math.max(0, rows.length - 5)));
    addText(textObject, 3, 'activity-rows', 12, 65, 552, 140,
      rows.length ? rows.slice(offset, offset + 5).join('\n') :
        activity?.openOrders === null || activity?.recentFills === null ? 'ACTIVITY DATA OFFLINE' : 'NO OPEN ORDERS OR RECENT FILLS', 3, true);
    addText(textObject, 4, 'activity-note', 12, 208, 552, 22, 'OPEN ORDERS ARE ACCOUNT-WIDE', 2);
    addText(textObject, 5, 'footer', 12, 232, 552, 46,
      freshness(context) + '\nSCROLL ACTIVITY', 3);
  } else if (screen === 'ALERTS') {
    addText(textObject, 1, 'header', 12, 6, 552, 24, symbolHeader(screen, context, index), 4);
    const rules = Array.isArray(context?.alerts?.rules) ? context.alerts.rules : [];
    const enabled = rules.filter((rule) => rule.enabled).length;
    addText(textObject, 2, 'alert-count', 12, 35, 552, 24,
      enabled + ' ENABLED | ' + rules.length + ' CONFIGURED', 4);
    const offset = Math.max(0, Math.min(viewState.alertOffset || 0, Math.max(0, rules.length - 5)));
    const rows = rules.slice(offset, offset + 5).map((rule) =>
      ruleLine(rule, viewState.alertStates?.get(rule.alertId)));
    addText(textObject, 3, 'alert-rules', 12, 65, 552, 122,
      rows.length ? rows.join('\n') : 'NO PRICE ALERTS CONFIGURED', 3, true);
    addText(textObject, 4, 'alert-note', 12, 188, 552, 44,
      'FOREGROUND ONLY - NO BACKGROUND NOTIFICATIONS\nEDIT RULES IN THE PRIVATE PHONE COMPANION', 2);
    addText(textObject, 5, 'footer', 12, 232, 552, 46,
      freshness(context) + '\nSCROLL ALERTS', 3);
  } else if (screen === 'SIGNALS') {
    const signalState = viewState.signals || {};
    const signals = Array.isArray(signalState.items) ? signalState.items : [];
    addText(textObject, 1, 'header', 12, 6, 552, 24, symbolHeader(screen, context, index), 4);
    addText(textObject, 2, 'signal-count', 12, 35, 552, 24,
      signals.length + ' RECENT SIGNALS · ' + (signalState.status || 'OFFLINE'), 4);
    if (!signals.length) {
      addText(textObject, 3, 'signal-empty', 12, 76, 552, 82,
        signalState.status === 'ONLINE' ? 'NO SELECTED-SOURCE SIGNALS YET' : 'CONNECT TELEGRAM SOURCES IN THE PHONE COMPANION', 3);
      addText(textObject, 4, 'signal-empty-note', 12, 166, 552, 42,
        'BOT API + PERSONAL ACCOUNT\nEXPLICIT SOURCE SELECTION ONLY', 2);
    } else {
      const rows = signals.slice(0, 3).map(signalSummaryLine);
      addText(textObject, 3, 'signal-list', 12, 68, 552, 94, rows.join('\n'), 4);
      const latest = signals[0];
      addText(textObject, 4, 'signal-source', 12, 166, 552, 24,
        String(latest.sourceName || 'TELEGRAM SOURCE').slice(0, 46) + ' · ' + signalAge(latest), 3);
      addText(textObject, 5, 'signal-excerpt', 12, 192, 552, 40, signalExcerpt(latest, 90), 2);
    }
    addText(textObject, 6, 'footer', 12, 229, 552, 56,
      freshness(context) + '\nOPEN DETAIL · EDIT/CREATE DRAFT IN PHONE', 3, true);
  } else if (screen === 'SIGNAL_DETAIL') {
    const signalState = viewState.signals || {};
    const signals = Array.isArray(signalState.items) ? signalState.items : [];
    const offset = Math.max(0, Math.min(viewState.signalOffset || 0, Math.max(0, signals.length - 1)));
    const signal = signals[offset];
    addText(textObject, 1, 'header', 12, 6, 552, 24, symbolHeader(screen, context, index), 4);
    if (!signal) {
      addText(textObject, 2, 'signal-empty', 12, 60, 552, 110,
        'NO SIGNAL DETAIL AVAILABLE\nCONNECT AND SELECT TELEGRAM SOURCES IN THE PHONE COMPANION', 3);
      addText(textObject, 3, 'footer', 12, 229, 552, 56, freshness(context) + '\nSCROLL TO REVIEW SIGNALS', 3, true);
    } else {
      addText(textObject, 2, 'signal-status', 12, 34, 552, 22,
        signalStatus(signal) + ' · ' + signalAge(signal) + ' · ' + (offset + 1) + '/' + signals.length, 4);
      addText(textObject, 3, 'signal-source', 12, 58, 552, 22,
        String(signal.sourceName || 'TELEGRAM SOURCE').slice(0, 48) + ' · ' + signal.connectorType, 3);
      addText(textObject, 4, 'signal-order', 12, 84, 552, 52,
        (signal.symbol || 'PAIR UNRESOLVED') + ' ' + (signal.side || 'SIDE UNRESOLVED') +
        '\nENTRY ' + (signal.entryPrice || '--') + ' · STOP ' + (signal.stopPrice || '--'), 4);
      addText(textObject, 5, 'signal-targets', 12, 136, 552, 35,
        'TARGETS ' + ((signal.targets || []).join(', ') || '--') + ' · TF ' + (signal.timeframe || '--'), 3);
      addText(textObject, 6, 'signal-excerpt', 12, 172, 552, 48, signalExcerpt(signal, 130), 2);
      addText(textObject, 7, 'footer', 12, 229, 552, 56,
        freshness(context) + '\nREVIEW/EDIT IN PHONE · SCROLL SIGNALS', 3, true);
    }
  } else if (screen === 'TRADE') {
    const trade = viewState.trade || {};
    const preview = trade.preview || null;
    const order = preview?.canonicalOrder || trade.order || trade.intent || null;
    const marketSnapshot = preview?.marketSnapshot || null;
    const risk = preview?.riskSnapshot || null;
    const sourceName = trade.intent?.source?.name?.replace(/\s+/g, ' ').trim().slice(0, 32);
    const provenance = trade.intent?.origin === 'TELEGRAM'
      ? '\nTELEGRAM · ' + (sourceName || 'SOURCE UNAVAILABLE') : '';
    const orderLabel = order
      ? order.side + ' ' + order.symbol + ' LIMIT GTC'
      : 'NO ORDER DRAFT';
    const parameterLine = trade.code
      ? 'PHONE APPROVAL CODE  ' + trade.code
      : order
        ? 'PRICE ' + order.price + '  QTY ' + (order.quantity || order.originalQuantity) +
          (risk?.notional ? '\nNOTIONAL ' + risk.notional + ' ' + (risk.quoteAsset || marketSnapshot?.quoteAsset || '') : '')
        : (trade.message || 'PREPARE A LIMIT ORDER IN THE PHONE COMPANION');
    const marketLine = marketSnapshot
      ? 'BID ' + marketSnapshot.bidPrice + '  ASK ' + marketSnapshot.askPrice +
        '\nSPREAD ' + marketSnapshot.spreadBps + 'bp / MAX ' + risk?.maxSpreadBps + 'bp'
      : trade.order
        ? trade.order.providerOrderId
          ? 'PROVIDER ORDER ' + trade.order.providerOrderId + '  ' + trade.order.status
          : 'ORDER STATUS ' + trade.order.status
        : 'MARKET AND RISK CHECKS RUN ON THE SERVER';
    const balanceLine = marketSnapshot
      ? 'FREE ' + marketSnapshot.freeBalance + ' ' + marketSnapshot.balanceAsset
      : trade.order
        ? 'FILLED ' + trade.order.executedQuantity + ' / ' + trade.order.originalQuantity
        : 'SPOT TESTNET ONLY · NO LIVE-MONEY ACCESS';
    const header = symbolHeader(screen, context, index);
    addText(textObject, 1, 'header', 12, 6, 552, 24,
      context?.fixture ? header.replace('SPOT TESTNET', 'FIXTURE') : header, 4);
    addText(textObject, 2, 'trade-order', 12, 31, 552, 51, orderLabel + provenance, 4);
    addText(textObject, 3, 'trade-parameters', 12, 82, 552, 51, parameterLine, 4);
    addText(textObject, 4, 'trade-market', 12, 133, 552, 51, marketLine, 3);
    addText(textObject, 5, 'trade-balance', 12, 184, 552, 48, balanceLine, 3);

    let captureName = 'trade-action';
    let captureText = 'TAP TO REFRESH TRADE STATE';
    if (trade.status === 'NEEDS_ACCESS') {
      captureName = 'trade-access';
      captureText = 'TAP TO REQUEST TRADE ACCESS';
    } else if (trade.status === 'WAITING_APPROVAL') {
      captureName = 'trade-access';
      captureText = 'WAITING FOR PHONE APPROVAL';
    } else if (trade.status === 'PREVIEW_READY') {
      captureName = 'trade-confirm';
      captureText = 'TAP ONCE TO CONFIRM ' + (order?.side || '') + ' LIMIT';
    } else if (trade.status === 'SUBMISSION_UNKNOWN') {
      captureName = 'trade-action';
      captureText = 'TAP TO RECONCILE · DO NOT RESUBMIT';
    } else if (trade.status === 'ORDER_RESULT' && trade.order &&
      ['NEW', 'PARTIALLY_FILLED', 'ACCEPTED'].includes(trade.order.status)) {
      captureName = 'trade-cancel';
      captureText = 'TAP TO REQUEST ORDER CANCEL';
    } else if (trade.status === 'CANCELING') {
      captureText = 'WAIT FOR BINANCE RESPONSE';
    } else if (trade.status === 'INVALIDATED') {
      captureText = 'TAP TO REFRESH SAME DRAFT';
    } else if (trade.status === 'BLOCKED') {
      captureName = 'trade-action';
      captureText = 'PREVIEW BLOCKED · EDIT ON PHONE';
    } else if (trade.status === 'NO_DRAFT') {
      captureName = 'trade-action';
      captureText = 'NO DRAFT · TAP TO CHECK AGAIN';
    }
    const quoteAge = marketSnapshot?.quoteAsOf
      ? Math.max(0, Math.floor((Date.now() - marketSnapshot.quoteAsOf) / 1000)) + 's'
      : '--';
    const footer = (trade.message || trade.status || 'TRADE CONTROL READY') +
      '\n' + (marketSnapshot ? 'QUOTE AGE ' + quoteAge + ' · ' : '') + captureText;
    addText(textObject, 6, captureName, 12, 232, 552, 56, footer, 4, true);
  } else {
    addText(textObject, 1, 'header', 12, 6, 552, 24, 'ESVANE | SESSION', 4);
    addText(textObject, 2, 'message', 12, 40, 552, 170, 'SESSION CONTEXT UNAVAILABLE', 3);
    addText(textObject, 3, 'footer', 12, 249, 552, 29, 'TAP TO RETRY', 3, true);
  }

  const page = new RebuildPageContainer({
    containerTotalNum: textObject.length + imageObject.length,
    textObject,
    imageObject,
    menuObject: MENU,
  });

  return {
    page,
    textCount: textObject.length,
    imageCount: imageObject.length,
    hasSparkline: imageObject.length > 0,
    sparklineData: buildSparklineData(sparkline),
  };
}
