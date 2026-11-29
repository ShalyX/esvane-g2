(() => {
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const svgNode = (tag, attrs = {}) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
    return element;
  };
  const iconPaths = {
    overview: ['M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z'],
    trading: ['M3 19h18', 'M5 16l4-5 4 2 6-8'],
    device: ['M2.5 10c.3-2 1.5-3 3.2-3h3.8c1.7 0 2.8 1 3 3-.2 2-1.3 3-3 3H5.7c-1.7 0-2.9-1-3.2-3z', 'M12.5 10c.2-2 1.3-3 3-3h2.8c1.7 0 2.9 1 3.2 3-.3 2-1.5 3-3.2 3h-2.8c-1.7 0-2.8-1-3-3z', 'M12.5 10h-1'],
    sessions: ['M4 6h16', 'M4 12h16', 'M4 18h16', 'M8 4v4', 'M15 10v4', 'M10 16v4'],
    sources: ['M21 3 3.8 10.1c-.9.4-.8 1.7.1 2l4.4 1.4 1.5 5.1c.3 1 1.5 1.2 2.1.3l2.6-3.7 4.4 3.2c.8.6 1.9.2 2.1-.8L23 4.5c.2-1-.9-1.8-2-1.5z', 'm8.3 13.5 10.2-7'],
    alerts: ['M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9', 'M10 21h4'],
    security: ['M12 22s8-3.8 8-10V5l-8-3-8 3v7c0 6.2 8 10 8 10z', 'm9 12 2 2 4-4'],
    search: ['m20 20-4.5-4.5', 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z'],
    bell: ['M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9', 'M10 21h4'],
    binance: ['M12 2 15.2 5.2 12 8.4 8.8 5.2z', 'm5.2 8.8 3.2 3.2-3.2 3.2L2 12z', 'm18.8 8.8 3.2 3.2-3.2 3.2-3.2-3.2z', 'm12 15.6 3.2 3.2-3.2 3.2-3.2-3.2z', 'm12 9.4 2.6 2.6-2.6 2.6-2.6-2.6z'],
    telegram: ['M21.5 3.5 2.7 10.8c-.9.35-.85 1.6.1 1.9l4.7 1.5 1.8 5.6c.3.9 1.5 1.1 2 .3l2.7-4 4.8 3.5c.8.6 2 .2 2.2-.8l3.3-13.4c.2-.9-.7-1.6-1.6-1.3z', 'm8.4 13.8 10.5-7.3']
  };
  const iconNode = (name) => {
    const svg = svgNode('svg', { viewBox: '0 0 24 24', width: 19, height: 19, 'aria-hidden': 'true', focusable: 'false' });
    const paths = iconPaths[name] || iconPaths.overview;
    for (const d of paths) {
      const path = svgNode('path', { d, fill: name === 'binance' ? 'currentColor' : 'none', stroke: name === 'binance' ? 'none' : 'currentColor', 'stroke-width': 1.65, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      svg.append(path);
    }
    return svg;
  };
  const pageHeading = (eyebrow, title, description) => {
    const header = make('header', 'app-page-heading');
    header.append(make('p', 'eyebrow', eyebrow), make('h1', '', title), make('p', 'page-caption', description));
    return header;
  };
  const actionButton = (label, view, className) => {
    const button = make('button', className, label);
    button.type = 'button';
    button.dataset.openView = view;
    return button;
  };

  const workArea = $('.work-area');
  const topbar = $('.topbar');
  const setupView = $('#setup-view');
  const settingsPanel = $('#settings-panel');
  const workspaceNav = $('#workspace-nav');
  const sessionSummary = $('#session-summary');
  const pairPanel = $('#pair-panel');
  const identityPanel = $('#identity-panel');
  const draftsView = $('#drafts-view');
  const sourcesView = $('#sources-view');
  if (!workArea || !topbar || !setupView || !settingsPanel || !workspaceNav || !draftsView || !sourcesView) return;

  const groups = Array.from(settingsPanel.querySelectorAll(':scope > .setting-group'));
  const marketGroup = groups.find((group) => $('#settings-form', group));
  const riskGroup = $('#risk-limits');
  const alertGroup = $('.alert-section', settingsPanel);
  const deviceGroup = groups.find((group) => $('#devices-list', group));
  const setupFeedback = $('#setup-feedback');
  const disconnectButton = $('#disconnect-settings-button');

  const topbarActions = make('div', 'topbar-actions');
  const environment = $('.environment', topbar);
  if (environment) topbarActions.append(environment);
  topbar.append(topbarActions);

  const appLayout = make('div', 'app-layout');
  appLayout.id = 'app-layout';
  appLayout.hidden = true;
  const sidebar = make('aside', 'app-sidebar');
  const sidebarBrand = make('div', 'sidebar-brand');
  const publicWordmark = $('.wordmark', topbar);
  if (publicWordmark) sidebarBrand.append(publicWordmark.cloneNode(true));
  const sidebarFoot = make('div', 'sidebar-foot');
  sidebarFoot.append(make('span', 'sidebar-foot-dot'), make('span', '', 'BINANCE SPOT TESTNET'));
  workspaceNav.replaceChildren();
  workspaceNav.className = 'workspace-nav';
  workspaceNav.setAttribute('aria-label', 'Companion workspace');
  const entries = [
    ['overview', 'Overview'], ['drafts', 'Trading'], ['device', 'G2 Device'],
    ['sessions', 'Sessions'], ['sources', 'Telegram'], ['alerts', 'Alerts'], ['security', 'Security']
  ];
  entries.forEach(([view, label]) => {
    const button = make('button', 'workspace-link');
    button.type = 'button';
    button.dataset.view = view;
    button.setAttribute('aria-pressed', 'false');
    const icon = make('span', 'nav-icon');
    icon.append(iconNode(view));
    button.append(icon, make('span', 'workspace-label', label));
    workspaceNav.append(button);
  });
  sidebar.append(sidebarBrand, workspaceNav, sidebarFoot);

  const appMain = make('div', 'app-main');
  const workspaceHeader = make('header', 'workspace-header');
  const workspaceHeaderCopy = make('div', 'workspace-header-copy');
  const workspaceGreeting = make('p', 'workspace-greeting', 'Good morning');
  workspaceGreeting.id = 'workspace-greeting';
  const workspaceHeading = make('h1', 'workspace-heading', 'Your trading companion');
  workspaceHeading.id = 'workspace-heading';
  const workspaceSubtitle = make('p', 'workspace-subtitle', 'G2 status loading - Binance Spot Testnet');
  workspaceSubtitle.id = 'workspace-subtitle';
  workspaceHeaderCopy.append(workspaceGreeting, workspaceHeading, workspaceSubtitle);

  const workspaceTools = make('div', 'workspace-tools');
  const searchWrap = make('div', 'workspace-search-wrap');
  const searchToggle = make('button', 'icon-button');
  searchToggle.type = 'button';
  searchToggle.setAttribute('aria-label', 'Search workspace');
  searchToggle.append(iconNode('search'));
  const searchInput = make('input', 'workspace-search');
  searchInput.type = 'search';
  searchInput.placeholder = 'Find a workspace view';
  searchInput.setAttribute('aria-label', 'Find a workspace view');
  searchInput.hidden = true;
  searchWrap.append(searchToggle, searchInput);

  const notificationButton = make('button', 'icon-button');
  notificationButton.type = 'button';
  notificationButton.setAttribute('aria-label', 'Open alerts');
  notificationButton.dataset.openView = 'alerts';
  notificationButton.append(iconNode('bell'));
  if (identityPanel) {
    const avatar = make('span', 'profile-avatar', 'E');
    avatar.id = 'profile-avatar';
    identityPanel.insertBefore(avatar, identityPanel.firstChild);
  }
  workspaceTools.append(searchWrap, notificationButton);
  if (identityPanel) workspaceTools.append(identityPanel);
  workspaceHeader.append(workspaceHeaderCopy, workspaceTools);

  searchToggle.addEventListener('click', () => {
    searchInput.hidden = !searchInput.hidden;
    if (searchInput.hidden) {
      searchInput.value = '';
      for (const button of workspaceNav.querySelectorAll('[data-view]')) button.hidden = false;
    } else {
      searchInput.focus();
    }
  });
  searchInput.addEventListener('input', () => {
    const query = searchInput.value.trim().toLowerCase();
    for (const button of workspaceNav.querySelectorAll('[data-view]')) {
      button.hidden = !button.querySelector('.workspace-label').textContent.toLowerCase().includes(query);
    }
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const first = Array.from(workspaceNav.querySelectorAll('[data-view]')).find((button) => !button.hidden);
    if (first) first.click();
    searchInput.hidden = true;
    searchInput.value = '';
    for (const button of workspaceNav.querySelectorAll('[data-view]')) button.hidden = false;
  });

  const viewHeadings = {
    overview: ['Your trading companion', 'Your connected G2, market watch and account activity.'],
    drafts: ['Trading', 'Prepare a limit-order draft for G2.'],
    device: ['G2 Device', 'Pair your glasses and manage their separate permissions.'],
    sessions: ['Sessions', 'Your active market, risk limits and session configuration.'],
    sources: ['Telegram', 'Manage the channels and conversations that can contribute signals.'],
    alerts: ['Alerts', 'Price thresholds for your active G2 session.'],
    security: ['Security', 'Your connections, access and permissions.']
  };
  const setWorkspaceHeading = (view) => {
    const copy = viewHeadings[view] || viewHeadings.overview;
    workspaceGreeting.hidden = view !== 'overview';
    workspaceHeading.textContent = copy[0];
    workspaceSubtitle.textContent = view === 'overview'
      ? (workspaceSubtitle.dataset.overviewText || copy[1])
      : copy[1];
  };
  window.addEventListener('esvane:view-change', (event) => setWorkspaceHeading(event.detail?.view || 'overview'));

  if (sessionSummary) appMain.append(sessionSummary);
  const statusBanner = $('#status');
  appMain.append(workspaceHeader);
  if (statusBanner) appMain.append(statusBanner);
  appLayout.append(sidebar, appMain);
  workArea.insertBefore(appLayout, setupView);

  const overview = make('section', 'app-screen overview-screen');
  overview.id = 'overview-view';

  const hero = make('section', 'overview-hero');
  const deviceProduct = make('div', 'overview-device-product');
  const deviceCopy = make('div', 'overview-device-copy');
  deviceCopy.append(
    make('p', 'eyebrow', 'EVEN REALITIES G2'),
    make('h2', 'device-product-name', 'G2'),
    make('p', 'device-product-status', 'Checking device connection')
  );
  $('.device-product-status', deviceCopy).id = 'overview-g2-status';
  const visual = make('div', 'overview-visual');
  const image = make('img', 'overview-product');
  image.src = '/assets/g2-product.png';
  image.alt = 'Even Realities G2 smart glasses';
  visual.append(image);
  deviceProduct.append(deviceCopy, visual);

  const deviceMetric = (label, valueId, value, note) => {
    const metric = make('div', 'overview-device-metric');
    metric.append(make('span', 'device-meta-label', label), make('strong', 'device-meta-state', value), make('small', 'device-meta-note', note));
    $('.device-meta-state', metric).id = valueId;
    return metric;
  };
  hero.append(
    deviceProduct,
    deviceMetric('BATTERY', 'overview-battery-value', 'Not reported', 'Telemetry unavailable'),
    deviceMetric('LAST SEEN', 'overview-last-seen-value', 'Checking...', 'G2 device heartbeat')
  );

  const connections = make('div', 'overview-connection-grid');
  const connectionCard = (iconName, label, valueId, noteId, note) => {
    const card = make('article', 'overview-connection-card');
    const icon = make('span', 'overview-integration-icon');
    icon.append(iconNode(iconName));
    const copy = make('div', 'overview-connection-copy');
    copy.append(make('span', 'overview-card-label', label), make('strong', 'overview-card-value', 'Checking...'), make('small', 'overview-card-note', note));
    $('.overview-card-value', copy).id = valueId;
    $('.overview-card-note', copy).id = noteId;
    card.append(icon, copy);
    return card;
  };
  connections.append(
    connectionCard('binance', 'Binance', 'overview-binance-status', 'overview-binance-note', 'Spot Testnet account'),
    connectionCard('telegram', 'Telegram', 'overview-telegram-status', 'overview-telegram-note', 'Selected signal sources'),
    connectionCard('sessions', 'Active session', 'overview-active-session', 'overview-active-session-note', 'Market Watch - Spot Testnet')
  );

  const liveGrid = make('div', 'overview-live-grid');
  const marketWatch = make('section', 'overview-panel overview-market-watch');
  const marketWatchHeading = make('header', 'overview-panel-heading');
  marketWatchHeading.append(make('h2', '', 'Market watch'), make('span', 'market-source-label', 'SPOT TESTNET'));
  marketWatch.append(marketWatchHeading);
  const marketRows = make('div', 'overview-market-rows');
  marketRows.id = 'overview-market-rows';
  marketRows.append(make('p', 'market-loading', 'Loading Spot Testnet market data...'));
  marketWatch.append(marketRows);

  const balanceGrid = make('div', 'overview-balance-grid');
  const balanceMetric = (assetId, amountId, lockedId) => {
    const block = make('div', 'overview-balance');
    block.append(make('span', 'balance-asset', assetId), make('strong', 'balance-amount', '--'), make('small', 'balance-locked', 'Locked --'));
    $('.balance-amount', block).id = amountId;
    $('.balance-locked', block).id = lockedId;
    return block;
  };
  balanceGrid.append(
    balanceMetric('BTC', 'overview-base-balance', 'overview-base-locked'),
    balanceMetric('USDT', 'overview-quote-balance', 'overview-quote-locked')
  );
  marketWatch.append(balanceGrid);

  const activityCard = make('section', 'overview-panel overview-activity-card');
  const activityHeading = make('header', 'overview-panel-heading');
  activityHeading.append(make('h2', '', 'Recent activity'), make('button', 'activity-view-all', 'View all >'));
  $('.activity-view-all', activityHeading).type = 'button';
  $('.activity-view-all', activityHeading).dataset.openView = 'drafts';
  activityCard.append(activityHeading);
  const activityList = make('div', 'overview-activity-list');
  activityList.id = 'overview-activity-list';
  activityList.append(make('p', 'activity-empty', 'Account activity will appear when available.'));
  activityCard.append(activityList);
  liveGrid.append(marketWatch, activityCard);

  overview.append(
    hero, connections, liveGrid,
    make('p', 'overview-footnote', 'Market data and account activity are sourced from Binance Spot Testnet. No sample account figures are displayed.')
  );

  const marketChartPanel = make('section', 'market-chart-panel');
  marketChartPanel.setAttribute('aria-label', 'Live Spot Testnet candlestick chart');
  const chartHeading = make('header', 'market-chart-heading');
  const chartTitle = make('div', 'market-chart-title');
  chartTitle.append(make('p', 'eyebrow', 'MARKET DATA - SPOT TESTNET'));
  const pairSelect = make('select', 'market-pair-select');
  pairSelect.id = 'market-chart-symbol-select';
  for (const symbol of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) {
    const option = make('option', '', symbol);
    option.value = symbol;
    pairSelect.append(option);
  }
  chartTitle.append(pairSelect);
  const chartQuote = make('div', 'market-chart-quote');
  chartQuote.append(
    make('strong', 'market-chart-price', '--'),
    make('span', 'market-chart-absolute', '--'),
    make('span', 'market-chart-change', '--')
  );
  chartHeading.append(chartTitle, chartQuote);
  const chartToolbar = make('div', 'market-chart-toolbar');
  chartToolbar.append(make('span', 'chart-live-state', 'LIVE TESTNET DATA'));
  const timeframeGroup = make('div', 'market-timeframes');
  for (const [label, interval] of [['1m', '1m'], ['5m', '5m'], ['15m', '15m'], ['1h', '1h'], ['4h', '4h'], ['1D', '1d']]) {
    const button = make('button', 'market-timeframe' + (interval === '15m' ? ' is-active' : ''), label);
    button.type = 'button';
    button.dataset.interval = interval;
    timeframeGroup.append(button);
  }
  chartToolbar.append(timeframeGroup);
  const chartStage = make('div', 'market-chart-stage');
  const chartSvg = svgNode('svg', { viewBox: '0 0 1000 370', role: 'img', 'aria-label': 'Live Spot Testnet candlestick chart' });
  chartSvg.classList.add('market-chart-svg');
  chartSvg.id = 'market-chart-svg';
  chartStage.append(chartSvg);
  const chartStatus = make('p', 'market-chart-status', 'Fetching BTCUSDT candles...');
  chartStatus.id = 'market-chart-status';
  marketChartPanel.append(chartHeading, chartToolbar, chartStage, chartStatus);

  const activityPanel = make('section', 'market-activity-panel');
  const activityTabs = make('nav', 'market-activity-tabs');
  activityTabs.setAttribute('aria-label', 'Market activity');
  for (const [label, key] of [['Balances', 'balances'], ['Orders', 'orders'], ['History', 'history']]) {
    const button = make('button', 'market-activity-tab' + (key === 'balances' ? ' is-active' : ''), label);
    button.type = 'button';
    button.dataset.marketTab = key;
    activityTabs.append(button);
  }
  const activityTable = make('div', 'market-activity-table');
  activityTable.id = 'market-activity-table';
  activityTable.append(make('p', 'activity-empty', 'Loading account activity...'));
  activityPanel.append(activityTabs, activityTable);

  const device = make('section', 'app-screen device-screen');
  device.id = 'device-view';
  device.append(pageHeading('WEARABLE', 'G2 Device', 'Pair your glasses, inspect the session and manage separately authorised access.'));
  if (pairPanel) device.append(pairPanel);
  if (deviceGroup) device.append(deviceGroup);

  const sessions = make('section', 'app-screen sessions-screen');
  sessions.id = 'sessions-view';
  sessions.append(pageHeading('CONFIGURATION', 'Sessions', 'Choose the active market and define the guardrails used before an order draft can be reviewed.'));
  if (setupFeedback) sessions.append(setupFeedback);
  if (marketGroup) sessions.append(marketGroup);
  if (riskGroup) sessions.append(riskGroup);

  const alerts = make('section', 'app-screen alerts-screen');
  alerts.id = 'alerts-view';
  alerts.append(pageHeading('AWARENESS', 'Price alerts', 'Manage the thresholds shown during an active G2 session. Alerts do not imply background monitoring.'));
  if (alertGroup) alerts.append(alertGroup);

  const security = make('section', 'app-screen security-screen');
  security.id = 'security-view';
  security.append(pageHeading('ACCESS & PERMISSIONS', 'Security', 'Review the connections and permissions that make up your Esvane session.'));
  const note = make('div', 'security-note');
  note.append(
    make('span', 'security-note-mark', 'OK'),
    make('p', '', 'Binance Spot Testnet credentials remain server-side. Esvane never requests withdrawal access. G2 trade access is separate from the read-only device session.')
  );
  security.append(note);
  if (disconnectButton) security.append(disconnectButton);

  const settingsHeading = $('.panel-heading', settingsPanel);
  if (settingsHeading) settingsHeading.remove();
  settingsPanel.replaceChildren();
  settingsPanel.classList.add('app-view-stack');
  const appViews = make('div', 'app-views');
  appViews.append(overview, draftsView, device, sessions, sourcesView, alerts, security);
  settingsPanel.append(appViews);
  appMain.append(settingsPanel);

  draftsView.classList.add('app-screen', 'trading-screen');
  const draftTitle = $('.page-title h1', draftsView);
  if (draftTitle) draftTitle.textContent = 'Trading';
  const titleBlock = $('.page-title', draftsView);
  if (titleBlock && !$('.page-caption', titleBlock)) {
    titleBlock.append(make('p', 'page-caption', 'Prepare a limit-order draft for G2.'));
  }
  const ticket = $('.draft-panel', draftsView);
  const inbox = $('.inbox-panel', draftsView);
  if (ticket) ticket.after(marketChartPanel, activityPanel);
  const sideSelect = $('#draft-side', ticket || draftsView);
  const sideControl = sideSelect?.closest('.side-control');
  if (sideSelect && sideControl) {
    const sideSwitch = make('div', 'order-side-switch');
    sideSwitch.setAttribute('role', 'group');
    sideSwitch.setAttribute('aria-label', 'Order side');
    sideSelect.hidden = true;
    for (const [side, label] of [['BUY', 'Buy'], ['SELL', 'Sell']]) {
      const option = make('button', 'order-side-option' + (sideSelect.value === side ? ' is-active' : ''), label);
      option.type = 'button';
      option.dataset.side = side;
      option.setAttribute('aria-pressed', String(sideSelect.value === side));
      option.addEventListener('click', () => {
        sideSelect.value = side;
        sideSelect.dispatchEvent(new Event('change', { bubbles: true }));
        sideSelect.dispatchEvent(new Event('input', { bubbles: true }));
      });
      sideSwitch.append(option);
    }
    sideSelect.addEventListener('change', () => {
      for (const option of sideSwitch.children) {
        const active = option.dataset.side === sideSelect.value;
        option.classList.toggle('is-active', active);
        option.setAttribute('aria-pressed', String(active));
      }
    });
    sideControl.append(sideSwitch);
  }

  sourcesView.classList.add('app-screen', 'telegram-screen');
  const sourceContent = $('.telegram-section', sourcesView);
  if (inbox && sourceContent) sourceContent.append(inbox);
  const sourceTitle = $('#sources-heading', sourcesView);
  if (sourceTitle) sourceTitle.textContent = 'Telegram';
  const sourceCaption = $('.page-caption', sourcesView);
  if (sourceCaption) sourceCaption.textContent = 'Choose the conversations that may contribute source-linked signals to your review workflow.';
  const openRisk = $('#open-risk-settings');
  if (openRisk) openRisk.textContent = 'Configure spread protection in Sessions';

  const numberText = (value, maximum = 8) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '--';
    return number.toLocaleString('en-US', { maximumFractionDigits: maximum });
  };
  const priceText = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '--';
    const digits = number >= 1000 ? 2 : number >= 1 ? 3 : 6;
    return number.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  };
  const percentText = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '--';
    return (number > 0 ? '+' : '') + number.toFixed(2) + '%';
  };
  const safeFetchJson = async (url) => {
    const response = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('MARKET_DATA_HTTP_' + response.status);
    return response.json();
  };
  const marketBase = 'https://testnet.binance.vision/api/v3/';
  let currentSymbol = 'BTCUSDT';
  let currentInterval = '15m';
  let currentContext = null;
  let currentDraft = null;
  let currentActivityTab = 'balances';
  let chartRequest = 0;
  let marketWatchRequest = 0;

  const drawMiniCandles = (rows) => {
    const svg = svgNode('svg', { viewBox: '0 0 116 34', role: 'img', 'aria-label': 'Recent candlesticks' });
    svg.classList.add('mini-candle-chart');
    if (!Array.isArray(rows) || !rows.length) return svg;
    const values = rows.map((row) => ({ open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]) }));
    const min = Math.min(...values.map((item) => item.low));
    const max = Math.max(...values.map((item) => item.high));
    const span = max - min || 1;
    const step = 108 / values.length;
    const bodyWidth = Math.max(2, step * 0.48);
    values.forEach((item, index) => {
      const x = 4 + step * index + step / 2;
      const y = (value) => 2 + (max - value) / span * 27;
      const rising = item.close >= item.open;
      const color = rising ? '#a5ed45' : '#e2675e';
      svg.append(svgNode('line', { x1: x, y1: y(item.high), x2: x, y2: y(item.low), stroke: color, 'stroke-width': 1.15 }));
      svg.append(svgNode('rect', {
        x: x - bodyWidth / 2, y: Math.min(y(item.open), y(item.close)),
        width: bodyWidth, height: Math.max(1.7, Math.abs(y(item.open) - y(item.close))),
        fill: color, rx: 0.6
      }));
    });
    return svg;
  };

  const renderMarketWatch = async () => {
    const request = ++marketWatchRequest;
    const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
    const rows = await Promise.all(symbols.map(async (symbol) => {
      const [ticker, candles] = await Promise.all([
        safeFetchJson(marketBase + 'ticker/24hr?symbol=' + symbol),
        safeFetchJson(marketBase + 'klines?symbol=' + symbol + '&interval=1m&limit=12')
      ]);
      return { symbol, ticker, candles };
    }));
    if (request !== marketWatchRequest) return;
    marketRows.replaceChildren();
    for (const item of rows) {
      const row = make('article', 'overview-market-row');
      const pair = make('div', 'market-pair');
      pair.append(make('strong', '', item.symbol), make('small', '', item.symbol.slice(0, -4) + '/USDT'));
      const chart = drawMiniCandles(item.candles);
      const price = make('strong', 'market-row-price', priceText(item.ticker.lastPrice));
      const change = make('span', 'market-row-change' + (Number(item.ticker.priceChangePercent) >= 0 ? ' is-up' : ' is-down'), percentText(item.ticker.priceChangePercent));
      row.append(pair, chart, price, change);
      marketRows.append(row);
    }
  };

  const renderOverviewActivity = () => {
    activityList.replaceChildren();
    const orders = currentContext && currentContext.activity ? currentContext.activity.openOrders : null;
    const fills = currentContext && currentContext.activity ? currentContext.activity.recentFills : null;
    const items = [];
    if (currentDraft) {
      const state = String(currentDraft.status || '').toUpperCase();
      items.push({
        title: 'G2 order draft',
        detail: state.includes('CONFIRM') ? 'Awaiting G2 confirmation' : 'Saved for G2 review',
        time: 'Pending'
      });
    }
    if (Array.isArray(fills)) {
      for (const fill of fills.slice(-3).reverse()) {
        items.push({
          title: (fill.side === 'BUY' ? 'Bought ' : 'Sold ') + numberText(fill.quantity) + ' ' + String(fill.symbol || '').replace(/USDT$/, ''),
          detail: 'Fill | ' + priceText(fill.price) + ' USDT',
          time: fill.time ? new Date(fill.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Recent'
        });
      }
    }
    if (Array.isArray(orders)) {
      for (const order of orders.slice(0, 2)) {
        items.push({
          title: order.side + ' order | ' + order.symbol,
          detail: order.status + ' | ' + numberText(order.originalQuantity) + ' at ' + priceText(order.price),
          time: order.time ? new Date(order.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Open'
        });
      }
    }
    if (!items.length) {
      activityList.append(make('p', 'activity-empty', currentContext ? 'No open orders or recent fills.' : 'Account activity is unavailable.'));
      return;
    }
    for (const item of items.slice(0, 4)) {
      const row = make('article', 'overview-activity-row');
      const mark = make('span', 'activity-mark', item.title.startsWith('Bought') ? '+' : item.title.startsWith('Sold') ? '-' : '*');
      const details = make('div', 'activity-details');
      details.append(make('strong', '', item.title), make('small', '', item.detail));
      row.append(mark, details, make('time', '', item.time));
      activityList.append(row);
    }
  };

  const renderMarketActivity = () => {
    activityTable.replaceChildren();
    const isBalances = currentActivityTab === 'balances';
    const isOrders = currentActivityTab === 'orders';
    const isHistory = currentActivityTab === 'history';
    const rows = !currentContext
      ? null
      : isBalances
        ? currentContext.account?.balances ?? null
        : isOrders
          ? currentContext.activity?.openOrders ?? null
          : currentContext.activity?.recentFills ?? null;
    const columns = isBalances
      ? ['Asset', 'Free', 'Locked']
      : isOrders
        ? ['Pair', 'Side', 'Type', 'Price', 'Quantity', 'Status']
        : ['Pair', 'Side', 'Price', 'Quantity', 'Fee', 'Time'];
    const tableClass = isBalances ? 'is-balances' : isOrders ? 'is-orders' : 'is-history';
    const table = make('div', 'market-activity-grid ' + tableClass);
    const header = make('div', 'market-activity-row market-activity-header');
    columns.forEach((label) => header.append(make('span', '', label)));
    table.append(header);
    if (!Array.isArray(rows) || rows.length === 0) {
      let message;
      if (!currentContext) {
        message = 'Account data is unavailable until the connection responds.';
      } else if (!Array.isArray(rows)) {
        message = isBalances
          ? 'Spot balances are unavailable. No account values are being inferred.'
          : isOrders
            ? 'Open orders are unavailable from Binance Spot Testnet.'
            : 'Recent fills are unavailable from Binance Spot Testnet.';
      } else {
        message = isBalances
          ? 'No non-zero Spot balances on this account.'
          : isOrders
            ? 'No open orders on this account.'
            : 'No recent fills for this market.';
      }
      activityTable.append(table, make('p', 'activity-empty', message));
      return;
    }
    const unrecognizedAssetCount = isBalances
      ? rows.filter((item) => {
          const asset = typeof item.asset === 'string' ? item.asset : '';
          return !(/^[A-Z0-9]{1,20}$/.test(asset) && /[A-Z]/.test(asset));
        }).length
      : 0;
    let displayedUnknownAssetCount = 0;
    for (const item of rows.slice(0, 8)) {
      const row = make('div', 'market-activity-row');
      const rawAsset = typeof item.asset === 'string' ? item.asset : '';
      const validAssetCode = /^[A-Z0-9]{1,20}$/.test(rawAsset) && /[A-Z]/.test(rawAsset);
      const assetLabel = isBalances
        ? validAssetCode ? (item.displayAsset || rawAsset) : 'Unknown asset ' + (++displayedUnknownAssetCount)
        : '';
      const values = isBalances
        ? [assetLabel, numberText(item.free), numberText(item.locked)]
        : isOrders
          ? [item.symbol, item.side, item.type, priceText(item.price), numberText(item.originalQuantity), item.status]
          : [item.symbol, item.side, priceText(item.price), numberText(item.quantity), numberText(item.commission) + ' ' + item.commissionAsset, item.time ? new Date(item.time).toLocaleString() : 'Recent'];
      values.forEach((value, index) => {
        const sideCell = !isBalances && index === 1;
        const unknownAssetCell = isBalances && index === 0 && value.startsWith('Unknown asset ');
        const className = sideCell
          ? 'activity-side ' + (value === 'BUY' ? 'is-buy' : 'is-sell')
          : unknownAssetCell ? 'asset-unrecognized' : '';
        const cell = make('span', className, value);
        row.append(cell);
      });
      table.append(row);
    }
    activityTable.append(table);
    if (isBalances && unrecognizedAssetCount > 0) {
      const message = unrecognizedAssetCount === 1
        ? '1 balance entry has a non-standard asset identifier.'
        : unrecognizedAssetCount + ' balance entries have non-standard asset identifiers.';
      activityTable.append(make('p', 'activity-empty',
        message + ' Amounts are preserved; raw labels are hidden.'));
    }
  };

  const updateOverviewContext = (context) => {
    currentContext = context;
    const account = context && context.account ? context.account : null;
    const base = account ? account.base : null;
    const quote = account ? account.quote : null;
    const set = (id, value) => {
      const element = document.getElementById(id);
      if (element) element.textContent = value;
    };
    set('overview-base-balance', base ? numberText(base.free) : 'Unavailable');
    set('overview-base-locked', base ? 'Locked ' + numberText(base.locked) + ' ' + (base.asset || '') : 'Account data unavailable');
    set('overview-quote-balance', quote ? numberText(quote.free) : 'Unavailable');
    set('overview-quote-locked', quote ? 'Locked ' + numberText(quote.locked) + ' ' + (quote.asset || '') : 'Account data unavailable');
    const labels = $$('.overview-balance .balance-asset', balanceGrid);
    if (labels[0]) labels[0].textContent = base && base.asset ? base.asset : (context && context.baseAsset ? context.baseAsset : 'BASE');
    if (labels[1]) labels[1].textContent = quote && quote.asset ? quote.asset : (context && context.quoteAsset ? context.quoteAsset : 'QUOTE');
    renderMarketActivity();
    renderOverviewActivity();
  };

  const setChartState = (message, state = 'idle') => {
    chartStatus.textContent = message;
    chartStatus.dataset.state = state;
  };

  const renderCandlestickChart = (rows) => {
    chartSvg.replaceChildren();
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('NO_CANDLE_DATA');
    const data = rows.map((row) => ({
      time: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
      low: Number(row[3]), close: Number(row[4]), volume: Number(row[5])
    }));
    const width = 1000, height = 370, left = 22, right = 90, top = 18, priceBottom = 260, volumeTop = 286, volumeBottom = 340;
    const plotWidth = width - left - right;
    const plotHeight = priceBottom - top;
    const min = Math.min(...data.map((item) => item.low));
    const max = Math.max(...data.map((item) => item.high));
    const span = max - min || 1;
    const maxVolume = Math.max(...data.map((item) => item.volume), 1);
    const y = (value) => top + (max - value) / span * plotHeight;
    const step = plotWidth / data.length;
    const bodyWidth = Math.max(3, step * 0.58);
    for (let i = 0; i <= 4; i++) {
      const value = max - (span * i / 4);
      const gy = top + plotHeight * i / 4;
      chartSvg.append(svgNode('line', { x1: left, y1: gy, x2: width - right + 8, y2: gy, class: 'chart-gridline' }));
      const label = svgNode('text', { x: width - 8, y: gy + 4, 'text-anchor': 'end', class: 'chart-axis-label' });
      label.textContent = priceText(value);
      chartSvg.append(label);
    }
    data.forEach((item, index) => {
      const x = left + step * index + step / 2;
      const rising = item.close >= item.open;
      const color = rising ? '#a5ed45' : '#e2675e';
      chartSvg.append(svgNode('line', { x1: x, y1: y(item.high), x2: x, y2: y(item.low), stroke: color, 'stroke-width': 1.35, class: 'chart-wick' }));
      chartSvg.append(svgNode('rect', {
        x: x - bodyWidth / 2, y: Math.min(y(item.open), y(item.close)),
        width: bodyWidth, height: Math.max(2, Math.abs(y(item.open) - y(item.close))),
        rx: 0.8, fill: color, class: 'chart-candle'
      }));
      const volumeHeight = item.volume / maxVolume * (volumeBottom - volumeTop);
      chartSvg.append(svgNode('rect', {
        x: x - bodyWidth / 2, y: volumeBottom - volumeHeight,
        width: bodyWidth, height: volumeHeight, fill: color, opacity: 0.42, class: 'chart-volume-bar'
      }));
      if (index % 8 === 0 || index === data.length - 1) {
        const label = svgNode('text', { x, y: volumeBottom + 18, 'text-anchor': 'middle', class: 'chart-time-label' });
        label.textContent = new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        chartSvg.append(label);
      }
    });
    const last = data[data.length - 1];
    const lastY = y(last.close);
    chartSvg.append(svgNode('line', { x1: left, y1: lastY, x2: width - right + 4, y2: lastY, class: 'chart-last-price-line' }));
    const lastLabel = svgNode('text', { x: width - 8, y: lastY - 7, 'text-anchor': 'end', class: 'chart-last-price-label' });
    lastLabel.textContent = priceText(last.close);
    chartSvg.append(lastLabel);
    const volumeLabel = svgNode('text', { x: left, y: volumeTop - 7, class: 'chart-axis-label' });
    volumeLabel.textContent = 'VOLUME';
    chartSvg.append(volumeLabel);
  };

  const loadTradingChart = async (symbol = currentSymbol, interval = currentInterval) => {
    const request = ++chartRequest;
    currentSymbol = symbol;
    currentInterval = interval;
    if (!Array.from(pairSelect.options).some((option) => option.value === symbol)) {
      const option = make('option', '', symbol);
      option.value = symbol;
      pairSelect.append(option);
    }
    pairSelect.value = symbol;
    for (const button of timeframeGroup.querySelectorAll('[data-interval]')) {
      button.classList.toggle('is-active', button.dataset.interval === interval);
    }
    setChartState('Fetching ' + symbol + ' ' + interval + ' candles...');
    try {
      const [ticker, candles] = await Promise.all([
        safeFetchJson(marketBase + 'ticker/24hr?symbol=' + encodeURIComponent(symbol)),
        safeFetchJson(marketBase + 'klines?symbol=' + encodeURIComponent(symbol) + '&interval=' + encodeURIComponent(interval) + '&limit=48')
      ]);
      if (request !== chartRequest) return;
      $('.market-chart-price', marketChartPanel).textContent = priceText(ticker.lastPrice);
      const absolute = $('.market-chart-absolute', marketChartPanel);
      const absoluteNumber = Number(ticker.priceChange);
      absolute.textContent = Number.isFinite(absoluteNumber) ? (absoluteNumber > 0 ? '+' : '') + priceText(ticker.priceChange) : '?';
      absolute.classList.toggle('is-up', absoluteNumber >= 0);
      absolute.classList.toggle('is-down', absoluteNumber < 0);
      const change = $('.market-chart-change', marketChartPanel);
      change.textContent = percentText(ticker.priceChangePercent);
      change.classList.toggle('is-up', Number(ticker.priceChangePercent) >= 0);
      change.classList.toggle('is-down', Number(ticker.priceChangePercent) < 0);
      renderCandlestickChart(candles);
      setChartState('Binance Spot Testnet | ' + candles.length + ' candles | Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), 'live');
    } catch (error) {
      if (request !== chartRequest) return;
      chartSvg.replaceChildren();
      setChartState('Market data unavailable | ' + error.message, 'error');
      $('.market-chart-price', marketChartPanel).textContent = '--';
      $('.market-chart-absolute', marketChartPanel).textContent = '--';
      $('.market-chart-change', marketChartPanel).textContent = '--';
    }
  };

  pairSelect.addEventListener('change', () => loadTradingChart(pairSelect.value, currentInterval));
  timeframeGroup.addEventListener('click', (event) => {
    const button = event.target.closest('[data-interval]');
    if (button) loadTradingChart(currentSymbol, button.dataset.interval);
  });
  activityTabs.addEventListener('click', (event) => {
    const button = event.target.closest('[data-market-tab]');
    if (!button) return;
    currentActivityTab = button.dataset.marketTab;
    for (const tab of activityTabs.querySelectorAll('[data-market-tab]')) tab.classList.toggle('is-active', tab === button);
    renderMarketActivity();
  });
  window.addEventListener('esvane:market-change', (event) => {
    const symbol = event.detail && event.detail.symbol;
    if (typeof symbol === 'string' && /^[A-Z0-9]{3,20}$/.test(symbol)) loadTradingChart(symbol, currentInterval);
  });
  window.addEventListener('esvane:device-update', (event) => {
    const devices = event.detail?.devices;
    const device = Array.isArray(devices) ? devices.find((item) => !item.revoked) : null;
    const set = (id, value) => {
      const element = document.getElementById(id);
      if (element) element.textContent = value;
    };
    set('overview-g2-status', device ? (device.tradeEnabled ? 'Connected - trade access enabled' : 'Connected - read-only') : 'Not paired');
    if (device?.lastSeenAt) {
      const seen = Date.parse(device.lastSeenAt);
      if (Number.isFinite(seen)) {
        const minutes = Math.max(0, Math.floor((Date.now() - seen) / 60000));
        set('overview-last-seen-value', minutes < 1 ? 'Just now' : minutes < 60 ? minutes + ' min ago' : minutes < 1440 ? Math.floor(minutes / 60) + ' hr ago' : Math.floor(minutes / 1440) + ' days ago');
      } else set('overview-last-seen-value', 'Not reported');
    } else set('overview-last-seen-value', 'Not reported');
    set('overview-battery-value', 'Not reported');
  });
  window.addEventListener('esvane:context-update', (event) => {
    const detail = event.detail || {};
    updateOverviewContext(detail.context || null);
  });
  window.addEventListener('esvane:overview-update', (event) => {
    const detail = event.detail || {};
    if (detail.selectedSymbol) {
      currentSymbol = detail.selectedSymbol;
      setTimeout(() => loadTradingChart(currentSymbol, currentInterval), 0);
    }
    currentDraft = detail.draft || null;
    const active = document.getElementById('overview-active-session');
    const activeNote = document.getElementById('overview-active-session-note');
    if (active) active.textContent = detail.selectedSymbol || 'No active market';
    if (activeNote) activeNote.textContent = 'Market Watch - Spot Testnet';
    renderOverviewActivity();
  });

  renderMarketWatch().catch(() => {
    marketRows.replaceChildren(make('p', 'market-error', 'Spot Testnet market data is unavailable.'));
  });
  loadTradingChart();
  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      renderMarketWatch().catch(() => {});
      loadTradingChart(currentSymbol, currentInterval);
    }
  }, 60000);
})();
