import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEvenHubPageContainer } from '@evenrealities/even_hub_sdk';
import { buildScreenPage, buildSparklineData, SCREEN_ORDER } from '../src/screens.js';

const context = {
  environment: 'SPOT_TESTNET',
  symbol: 'BTCUSDT',
  baseAsset: 'BTC',
  quoteAsset: 'USDT',
  market: {
    lastPrice: '50000.10000000',
    change24hPercent: '-1.25000000',
    bid: { price: '50000.00000000', quantity: '0.5' },
    ask: { price: '50000.10000000', quantity: '0.4' },
    spread: '0.1',
    spreadPercent: '0.000199',
    sparkline: Array.from({ length: 24 }, (_, index) => ({ time: index, close: String(50000 + index * 5) })),
    depth: {
      asks: [{ price: '50000.10', quantity: '0.4' }, { price: '50000.20', quantity: '0.3' }],
      bids: [{ price: '50000.00', quantity: '0.5' }, { price: '49999.90', quantity: '0.6' }],
    },
    components: { ticker: { status: 'LIVE', asOf: '2026-11-25T10:00:00.000Z', ageMs: 1000 } },
  },
  account: {
    base: { asset: 'BTC', free: '0.01230000', locked: '0.00010000' },
    quote: { asset: 'USDT', free: '120.50000000', locked: '10.00000000' },
    balances: [
      { asset: 'BTC', free: '0.01230000', locked: '0.00010000' },
      { asset: 'USDT', free: '120.50000000', locked: '10.00000000' },
      { asset: 'ETH', free: '0.25000000', locked: '0.00000000' },
    ],
  },
  activity: {
    openOrderCount: 1,
    openOrders: [{ symbol: 'ETHUSDT', side: 'BUY', price: '2000.00', originalQuantity: '0.5', status: 'NEW' }],
    recentFills: [{ symbol: 'BTCUSDT', side: 'BUY', quantity: '0.001', price: '50000.10' }],
  },
  alerts: {
    status: 'READY',
    activeCount: 1,
    rules: [{ alertId: 'rule-1', symbol: 'BTCUSDT', direction: 'ABOVE', targetPrice: '70000', enabled: true }],
  },
  pnl: { status: 'UNAVAILABLE', reason: 'BASIS_INCOMPLETE' },
  freshness: {
    market: { status: 'LIVE', asOf: '2026-11-25T10:00:00.000Z', ageMs: 1000 },
    account: { status: 'LIVE', asOf: '2026-11-25T10:00:00.000Z', ageMs: 2000 },
    activity: { status: 'LIVE', asOf: '2026-11-25T10:00:00.000Z', ageMs: 3000 },
  },
};

test('all eight screens validate against installed Even Hub SDK 0.0.16', () => {
  assert.deepEqual(SCREEN_ORDER, ['SESSION', 'MARKET', 'ACCOUNT', 'ACTIVITY', 'ALERTS', 'TRADE', 'SIGNALS', 'SIGNAL_DETAIL']);
  for (const screen of SCREEN_ORDER) {
    const built = buildScreenPage(screen, context, { alertStates: new Map() });
    const result = validateEvenHubPageContainer(built.page);
    assert.equal(result.valid, true, screen + ': ' + result.code);
    assert.equal(built.page.containerTotalNum, built.textCount + built.imageCount);
    assert.ok(built.textCount <= 8, screen + ' exceeds text-container limit');
    assert.ok(built.imageCount <= 4, screen + ' exceeds image-container limit');
    assert.equal(built.page.textObject.filter((item) => item.isEventCapture === 1).length, 1);
    assert.equal(built.page.menuObject.menuItems.length, 8);
    assert.equal(new Set(built.page.menuObject.menuItems.map((item) => item.itemID)).size, 8);
  }
});

test('Session Pulse and Market include one bounded sparkline image; other views remain text-only', () => {
  for (const screen of ['SESSION', 'MARKET']) {
    const built = buildScreenPage(screen, context);
    assert.equal(built.imageCount, 1);
    const image = built.page.imageObject[0];
    assert.ok(image.width >= 20 && image.width <= 288);
    assert.ok(image.height >= 20 && image.height <= 144);
    assert.equal(built.sparklineData.length, image.width * image.height);
  }
  for (const screen of ['ACCOUNT', 'ACTIVITY', 'ALERTS', 'TRADE', 'SIGNALS', 'SIGNAL_DETAIL']) {
    assert.equal(buildScreenPage(screen, context).imageCount, 0);
  }
});

test('Telegram signal inbox and detail screens show source, explicit fields and review state', () => {
  const signals = {
    status: 'ONLINE',
    items: [
      { signalId: 'signal-1', sourceName: 'Private Desk', connectorType: 'MTPROTO', messageTimestamp: '2026-11-26T10:00:00.000Z', symbol: 'BTCUSDT', side: 'BUY', entryPrice: '65000', stopPrice: '64000', targets: ['68000'], timeframe: '15m', excerpt: 'BUY BTCUSDT ENTRY: 65000 SL: 64000 TP1: 68000', status: 'READY_FOR_ORDER_DRAFT', isSponsored: false },
      { signalId: 'signal-2', sourceName: 'Public Channel', connectorType: 'BOT_API', messageTimestamp: '2026-11-26T09:59:00.000Z', symbol: null, side: null, entryPrice: null, stopPrice: null, targets: [], timeframe: null, excerpt: 'Sponsored market announcement', status: 'NEEDS_REVIEW', isSponsored: true },
    ],
  };
  const inbox = buildScreenPage('SIGNALS', context, { signals });
  const inboxText = inbox.page.textObject.map((item) => item.content).join('\n');
  assert.match(inboxText, /2 RECENT SIGNALS/);
  assert.match(inboxText, /BTCUSDT BUY 65000/);
  assert.match(inboxText, /Private Desk/);
  assert.equal(validateEvenHubPageContainer(inbox.page).valid, true);
  assert.deepEqual(inbox.page.textObject.filter((item) => item.isEventCapture === 1)
    .map((item) => item.containerName), ['footer']);

  const detail = buildScreenPage('SIGNAL_DETAIL', context, { signals, signalOffset: 0 });
  const detailText = detail.page.textObject.map((item) => item.content).join('\n');
  assert.match(detailText, /READY FOR ORDER DRAFT/);
  assert.match(detailText, /BTCUSDT BUY/);
  assert.match(detailText, /ENTRY 65000/);
  assert.match(detailText, /TARGETS 68000/);
  assert.match(detailText, /Private Desk/);
  assert.equal(validateEvenHubPageContainer(detail.page).valid, true);

  const sponsored = buildScreenPage('SIGNAL_DETAIL', context, { signals, signalOffset: 1 });
  const sponsoredText = sponsored.page.textObject.map((item) => item.content).join('\n');
  assert.match(sponsoredText, /SPONSORED/);
  assert.match(sponsoredText, /NOT PARSED/);
});
test('sparkline data is bounded grayscale bytes and handles empty/flat data', () => {
  const line = buildSparklineData(context.market.sparkline, 210, 52);
  assert.equal(line.length, 210 * 52);
  assert.ok(line.every((value) => Number.isInteger(value) && value >= 0 && value <= 255));
  assert.ok(line.some((value) => value > 200));
  assert.equal(buildSparklineData([], 20, 20).length, 400);
  assert.equal(buildSparklineData([{ close: '5' }, { close: '5' }], 20, 20).length, 400);
});

test('screen copy preserves explicit Spot, freshness, PnL and foreground-alert boundaries', () => {
  const session = buildScreenPage('SESSION', context);
  const sessionText = session.page.textObject.map((item) => item.content).join('\n');
  assert.match(sessionText, /SPOT TESTNET/);
  assert.match(sessionText, /PNL N\/A - BASIS INCOMPLETE/);
  assert.match(sessionText, /MKT LIVE/);

  const alerts = buildScreenPage('ALERTS', context);
  const alertsText = alerts.page.textObject.map((item) => item.content).join('\n');
  assert.match(alertsText, /FOREGROUND ONLY/);
  assert.match(alertsText, /NO BACKGROUND NOTIFICATIONS/);
});


test('freshness is independently labelled and a missing chart is not rendered as a synthetic line', () => {
  const partial = {
    ...context,
    freshness: {
      market: { status: 'LIVE', asOf: '2026-11-25T10:00:00.000Z', ageMs: 7000 },
      account: { status: 'OFFLINE', asOf: null, ageMs: null },
      activity: { status: 'PARTIAL', asOf: '2026-11-25T10:00:00.000Z', ageMs: 3000 },
    },
  };
  const screen = buildScreenPage('SESSION', partial, { hideSparkline: true });
  const text = screen.page.textObject.map((item) => item.content).join('\\n');
  assert.match(text, /MKT STALE 7s/);
  assert.match(text, /ACC OFFLINE/);
  assert.match(text, /ACT PARTIAL 3s/);
  assert.equal(screen.imageCount, 0);
});

test('active alert state and one-time crossing banner are represented without implying background delivery', () => {
  const screen = buildScreenPage('ALERTS', context, {
    alertStates: new Map([['rule-1', { armed: false, triggered: true }]]),
  });
  const text = screen.page.textObject.map((item) => item.content).join('\\n');
  assert.match(text, /TRIGGERED/);
  assert.match(text, /FOREGROUND ONLY/);

  const pulse = buildScreenPage('SESSION', context, { alertBanner: 'ALERT BTCUSDT ABOVE 70000' });
  const pulseText = pulse.page.textObject.map((item) => item.content).join('\\n');
  assert.match(pulseText, /ALERT BTCUSDT ABOVE 70000/);
});


test('Session Pulse exposes both quote lines and Market shows five bid and ask levels side by side', () => {
  const session = buildScreenPage('SESSION', context);
  const sessionText = session.page.textObject.map((item) => item.content).join('\n');
  assert.match(sessionText, /BID 50000  ASK 50000\.1/);
  assert.match(sessionText, /DOUBLE-TAP EXIT/);
  assert.match(sessionText, /SPREAD 0\.1 \/ 0\.000199%/);

  const levels = Array.from({ length: 5 }, (_, index) => ({
    price: (50000 + index).toFixed(2),
    quantity: (0.4 + index / 10).toFixed(4),
  }));
  const marketContext = {
    ...context,
    market: { ...context.market, depth: { asks: levels, bids: levels.map((row) => ({ ...row, price: (49999 - Number(row.price) + 50000).toFixed(2) })) } },
  };
  const market = buildScreenPage('MARKET', marketContext);
  const asks = market.page.textObject.find((item) => item.containerName === 'asks');
  const bids = market.page.textObject.find((item) => item.containerName === 'bids');
  assert.equal(asks.content.split('\n').length, 3);
  assert.equal(bids.content.split('\n').length, 3);
  assert.match(asks.content, /ASK 50000\.00/);
  assert.match(bids.content, /BID 49999\.00/);
  const scrolled = buildScreenPage('MARKET', marketContext, { depthOffset: 2 });
  assert.equal(scrolled.page.textObject.find((item) => item.containerName === 'asks').content.split('\n').length, 3);
  assert.match(scrolled.page.textObject.find((item) => item.containerName === 'asks').content, /ASK 50004\.00/);
  assert.equal(market.textCount, 7);
  assert.equal(validateEvenHubPageContainer(market.page).valid, true);
});


test('all eight views keep text and images inside the 576x288 display with unclipped two-line footers', () => {
  for (const screen of SCREEN_ORDER) {
    const built = buildScreenPage(screen, context, { alertStates: new Map() });
    for (const item of built.page.textObject) {
      assert.ok(item.xPosition >= 0 && item.yPosition >= 0, screen + ' has a negative text origin');
      assert.ok(item.xPosition + item.width <= 576, screen + ' text exceeds display width: ' + item.containerName);
      assert.ok(item.yPosition + item.height <= 288, screen + ' text exceeds display height: ' + item.containerName);
    }
    for (const item of built.page.imageObject) {
      assert.ok(item.xPosition >= 0 && item.yPosition >= 0, screen + ' has a negative image origin');
      assert.ok(item.xPosition + item.width <= 576, screen + ' image exceeds display width');
      assert.ok(item.yPosition + item.height <= 288, screen + ' image exceeds display height');
    }
    const footer = built.page.textObject.find((item) => item.containerName === 'footer') ||
      (screen === 'TRADE' ? built.page.textObject.find((item) => item.isEventCapture === 1) : null);
    assert.ok(footer, screen + ' footer is missing');
    assert.ok(footer.height >= 44, screen + ' footer has insufficient height for two lines');
    assert.equal(footer.content.split('\n').length, 2, screen + ' footer must stay within two lines');
    if (screen === 'SESSION') {
      const balances = built.page.textObject.find((item) => item.containerName === 'balances');
      assert.ok(balances.height >= 48, 'Session Pulse needs enough height for both free/locked balance lines');
    }
    if (screen === 'ALERTS') {
      const note = built.page.textObject.find((item) => item.containerName === 'alert-note');
      assert.ok(note.height >= 44, 'Alerts disclosure must fit on two complete lines');
    }
  }

  const alerted = buildScreenPage('SESSION', context, {
    alertBanner: 'ALERT BTCUSDT ABOVE 70000',
  });
  const alertFooter = alerted.page.textObject.find((item) => item.containerName === 'footer');
  assert.equal(alertFooter.content, 'ALERT BTCUSDT ABOVE 70000\n' + 'MKT LIVE 1s | ACC LIVE 2s | ACT LIVE 3s');
});


test('fully offline provider context renders explicit unavailable states without fabricated numeric values', () => {
  const offline = {
    ...context,
    market: {
      ...context.market,
      lastPrice: null,
      change24hPercent: null,
      bid: null,
      ask: null,
      spread: null,
      spreadPercent: null,
      sparkline: null,
      depth: null,
      components: {
        ticker: { status: 'OFFLINE', asOf: null, ageMs: null },
        book: { status: 'OFFLINE', asOf: null, ageMs: null },
        sparkline: { status: 'OFFLINE', asOf: null, ageMs: null },
        depth: { status: 'OFFLINE', asOf: null, ageMs: null },
      },
    },
    account: { base: null, quote: null, balances: null },
    activity: { openOrderCount: null, openOrders: null, recentFills: null },
    alerts: { status: 'EMPTY', activeCount: 0, rules: [] },
    freshness: {
      market: { status: 'OFFLINE', asOf: null, ageMs: null },
      account: { status: 'OFFLINE', asOf: null, ageMs: null },
      activity: { status: 'OFFLINE', asOf: null, ageMs: null },
    },
  };

  for (const screen of SCREEN_ORDER.filter((item) => item !== 'TRADE')) {
    const built = buildScreenPage(screen, offline, { hideSparkline: true });
    const text = built.page.textObject.map((item) => item.content).join('\\n');
    assert.doesNotMatch(text, /NaN|undefined|Infinity/);
    assert.doesNotMatch(text, /50000|0\\.01230000|120\\.50000000/);
    assert.equal(built.imageCount, 0, screen + ' must not draw a missing chart');
    assert.match(text, /MKT OFFLINE/);
    assert.match(text, /ACC OFFLINE/);
    assert.match(text, /ACT OFFLINE/);

    if (screen === 'SESSION') {
      assert.match(text, /ACCOUNT DATA UNAVAILABLE/);
      assert.match(text, /BID --  ASK --/);
    }
    if (screen === 'MARKET') {
      assert.match(text, /ASK BOOK OFFLINE/);
      assert.match(text, /BID BOOK OFFLINE/);
    }
    if (screen === 'ACCOUNT') {
      assert.match(text, /ACCOUNT DATA OFFLINE/);
    }
    if (screen === 'ACTIVITY') {
      assert.match(text, /ACTIVITY DATA OFFLINE/);
    }
    if (screen === 'ALERTS') {
      assert.match(text, /NO PRICE ALERTS CONFIGURED/);
    }
  }
});

test('Account pins selected base/quote balances and scrolls only the remaining Spot assets', () => {
  const first = buildScreenPage('ACCOUNT', context);
  const base = first.page.textObject.find((item) => item.containerName === 'base');
  const quote = first.page.textObject.find((item) => item.containerName === 'quote');
  const heading = first.page.textObject.find((item) => item.containerName === 'holdings-header');
  const holdings = first.page.textObject.find((item) => item.containerName === 'holdings');
  const footer = first.page.textObject.find((item) => item.containerName === 'footer');

  assert.match(base.content, /BTC FREE 0\.01230000/);
  assert.match(quote.content, /USDT FREE 120\.50000000/);
  assert.equal(heading.content, 'OTHER SPOT ASSETS 1 | FREE / LOCKED');
  assert.equal(holdings.content, 'ETH FREE 0.25000000 LOCKED 0.00000000');
  assert.doesNotMatch(holdings.content, /BTC|USDT/);
  assert.match(footer.content, /ALL HOLDINGS VISIBLE/);
  assert.ok(holdings.height >= 70);

  const expanded = {
    ...context,
    account: {
      ...context.account,
      balances: [
        ...context.account.balances,
        { asset: 'BNB', free: '1.00000000', locked: '0.00000000' },
        { asset: 'SOL', free: '2.00000000', locked: '0.00000000' },
        { asset: 'ADA', free: '3.00000000', locked: '0.00000000' },
      ],
    },
  };
  const scrolled = buildScreenPage('ACCOUNT', expanded, { accountOffset: 1 });
  const visible = scrolled.page.textObject.find((item) => item.containerName === 'holdings');
  const scrolledFooter = scrolled.page.textObject.find((item) => item.containerName === 'footer');
  assert.equal(visible.content.split('\n').length, 3);
  assert.match(visible.content, /BNB FREE/);
  assert.match(visible.content, /SOL FREE/);
  assert.match(visible.content, /ADA FREE/);
  assert.doesNotMatch(visible.content, /ETH FREE/);
  assert.match(scrolledFooter.content, /SCROLL HOLDINGS/);
});

test('Account screen masks malformed asset identifiers without changing reported balances', () => {
  const malformed = {
    ...context,
    account: {
      ...context.account,
      balances: [
        ...context.account.balances,
        { asset: '456', displayAsset: 'UNKNOWN ASSET', free: '10000.00000000', locked: '0' },
        { asset: '\u6d4b\u8bd5\u5e01', displayAsset: 'UNKNOWN ASSET', free: '10000.00000000', locked: '0' },
      ],
    },
  };
  const built = buildScreenPage('ACCOUNT', malformed);
  const holdings = built.page.textObject.find((item) => item.containerName === 'holdings');
  assert.match(holdings.content, /UNKNOWN ASSET FREE 10000\.00000000 LOCKED 0/);
  assert.doesNotMatch(holdings.content, /456|\u6d4b\u8bd5\u5e01/);
  assert.match(holdings.content, /ETH FREE 0\.25000000/);
});

test('Trade screen renders a complete Testnet preview and captures only the exact one-tap confirmation region', () => {
  const preview = {
    canonicalOrder: {
      symbol: 'BTCUSDT', side: 'BUY', orderType: 'LIMIT', timeInForce: 'GTC',
      price: '50000.00', quantity: '0.00100',
    },
    marketSnapshot: {
      bidPrice: '49999.00', askPrice: '50001.00', spreadBps: 1,
      freeBalance: '1000.00', balanceAsset: 'USDT', quoteAsOf: Date.now(),
    },
    riskSnapshot: {
      notional: '50', maxSpreadBps: 10, quoteAsset: 'USDT',
    },
  };
  const built = buildScreenPage('TRADE', context, {
    trade: {
      status: 'PREVIEW_READY', preview, message: 'REVIEW EVERY FIELD · TESTNET ONLY',
      intent: { origin: 'TELEGRAM', source: { name: 'Trade Signals', connector: 'BOT_API' } },
    },
  });
  const validation = validateEvenHubPageContainer(built.page);
  assert.equal(validation.valid, true, validation.code);
  const captures = built.page.textObject.filter((item) => item.isEventCapture === 1);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].containerName, 'trade-confirm');
  assert.match(captures[0].content, /TAP ONCE TO CONFIRM BUY LIMIT/);
  const text = built.page.textObject.map((item) => item.content).join('\n');
  assert.match(text, /SPOT TESTNET/);
  assert.match(text, /BUY BTCUSDT LIMIT GTC/);
  assert.match(text, /TELEGRAM · Trade Signals/);
  assert.match(text, /PRICE 50000\.00/);
  assert.match(text, /QTY 0\.00100/);
  assert.match(text, /NOTIONAL 50 USDT/);
  assert.match(text, /BID 49999\.00/);
  assert.match(text, /ASK 50001\.00/);
  assert.match(text, /FREE 1000\.00 USDT/);
  assert.doesNotMatch(text, /CAP 100\.00 USDT/);

  const waiting = buildScreenPage('TRADE', context, {
    trade: {
      status: 'WAITING_APPROVAL',
      code: '12345678',
      message: 'ENTER THIS CODE IN THE PHONE COMPANION',
    },
  });
  const waitingCapture = waiting.page.textObject.find((item) => item.isEventCapture === 1);
  assert.equal(waitingCapture.containerName, 'trade-access');
  assert.match(waitingCapture.content, /WAITING FOR PHONE APPROVAL/);
  assert.match(waiting.page.textObject.map((item) => item.content).join('\n'), /12345678/);
});

test('CANCEL_UNKNOWN is shown as reconciliation, never as another blind cancel action', () => {
  const built = buildScreenPage('TRADE', context, {
    trade: {
      status: 'ORDER_RESULT',
      order: {
        orderId: 'order-unknown',
        symbol: 'BTCUSDT',
        side: 'BUY',
        status: 'CANCEL_UNKNOWN',
        providerOrderId: '7001',
        executedQuantity: '0',
        originalQuantity: '0.00100',
      },
      message: 'CANCEL STATUS UNKNOWN · RECONCILE WITH BINANCE',
    },
  });
  const capture = built.page.textObject.find((item) => item.isEventCapture === 1);
  assert.equal(capture.containerName, 'trade-action');
  assert.doesNotMatch(capture.content, /REQUEST ORDER CANCEL/);
});
