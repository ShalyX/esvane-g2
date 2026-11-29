import { Auth0Client } from '@auth0/auth0-spa-js';
import { createTelegramUi } from './telegram-ui.js';
import { isTelegramConnectorConnected } from './connector-status.js';

const AUTH0_CONFIG = __AUTH0_CONFIG__;
const DEMO_MODE = window.location.pathname === '/demo' || new URLSearchParams(window.location.search).get('demo') === '1';
const authPanel = document.querySelector('#auth-panel');
const identityPanel = document.querySelector('#identity-panel');
const identityText = document.querySelector('#identity-text');
const loginButton = document.querySelector('#login-button');
const logoutButton = document.querySelector('#logout-button');
const claimPanel = document.querySelector('#claim-panel');
const claimText = document.querySelector('#claim-text');
const claimButton = document.querySelector('#claim-button');
const connectPanel = document.querySelector('#connect-panel');
const connectForm = document.querySelector('#connect-form');
const apiKeyInput = document.querySelector('#api-key');
const apiSecretInput = document.querySelector('#api-secret');
const tradeCheck = document.querySelector('#trade-check');
const connectButton = document.querySelector('#connect-button');
const pairPanel = document.querySelector('#pair-panel');
const pairCodeInput = document.querySelector('#pairing-code');
const pairButton = document.querySelector('#pair-button');
const recoverDraft = document.querySelector('#recover-draft');
const revokeButton = document.querySelector('#revoke-button');
const statusPanel = document.querySelector('#status');
const statusText = document.querySelector('#status-text');
const accountText = document.querySelector('#connected-account');
const settingsPanel = document.querySelector('#settings-panel');
const settingsForm = document.querySelector('#settings-form');
const selectedSymbolInput = document.querySelector('#selected-symbol');
const saveSettingsButton = document.querySelector('#save-settings-button');
const alertForm = document.querySelector('#alert-form');
const alertDirectionInput = document.querySelector('#alert-direction');
const alertPriceInput = document.querySelector('#alert-price');
const addAlertButton = document.querySelector('#add-alert-button');
const alertsList = document.querySelector('#alerts-list');
const alertCount = document.querySelector('#alert-count');
const disconnectSettingsButton = document.querySelector('#disconnect-settings-button');
const tradeSettingsForm = document.querySelector('#trade-settings-form');
const maxSpreadInput = document.querySelector('#max-spread-bps');
const saveTradeSettingsButton = document.querySelector('#save-trade-settings-button');
const tradeQuoteAsset = document.querySelector('#trade-quote-asset');
const draftQuoteAsset = document.querySelector('#draft-quote-asset');
const draftBaseAsset = document.querySelector('#draft-base-asset');
const devicesList = document.querySelector('#devices-list');
const tradeAccessForm = document.querySelector('#trade-access-form');
const tradeAccessCodeInput = document.querySelector('#trade-access-code');
const enableTradeAccessButton = document.querySelector('#enable-trade-access-button');
const tradeDraftForm = document.querySelector('#trade-draft-form');
const draftSideInput = document.querySelector('#draft-side');
const draftPriceInput = document.querySelector('#draft-price');
const draftQuantityInput = document.querySelector('#draft-quantity');
const tradeDraftStatus = document.querySelector('#trade-draft-status');
const createDraftButton = document.querySelector('#create-draft-button');
const workspaceNav = document.querySelector('#workspace-nav');
const sessionSummary = document.querySelector('#session-summary');
const sessionG2 = document.querySelector('#session-g2');
const setupIntro = document.querySelector('#setup-intro');
const draftMarket = document.querySelector('#draft-market');
const draftNotional = document.querySelector('#draft-notional');
const draftLimits = document.querySelector('#draft-limits');
const openRiskSettingsButton = document.querySelector('#open-risk-settings');
const draftSource = document.querySelector('#draft-source');
const draftFeedback = document.querySelector('#draft-feedback');
const setupFeedback = document.querySelector('#setup-feedback');
const views = Object.fromEntries(['overview', 'drafts', 'device', 'sessions', 'sources', 'alerts', 'security', 'setup'].map(name => [
  name, document.querySelector('#' + name + '-view'),
]));

const API_ORIGIN = '';

function apiUrl(path) {
  if (!path.startsWith('/api/v1/')) throw new Error('INVALID_API_ROUTE');
  return API_ORIGIN + path;
}

let auth0Client = null;
let auth0AccessToken = null;
let identityState = null;
let setupToken = null;
let managementAccessToken = null;
let selectedSymbol = 'BTCUSDT';
let selectedBaseAsset = 'BTC';
let selectedQuoteAsset = 'USDT';
let currentDraftIntentId = null;
let sourceSignalIdForDraft = null;
let pendingSignal = null;
let savedRiskLimits = null;
let savedDraft = null;
let draftSaving = false;
let draftSourceName = null;
const telegramUi = createTelegramUi({
  managementRequest, status, onUseSignal: prepareDraftFromSignal,
  onSignalsLoaded: () => { renderDraftSource(); renderOverview(); },
});

function openView(name) {
  for (const [key, view] of Object.entries(views)) view.hidden = key !== name;
  for (const button of workspaceNav.querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === name));
  }
  window.dispatchEvent(new CustomEvent('esvane:view-change', { detail: { view: name } }));
}

function openSetupFor(input, message) {
  openView('sessions');
  input.closest('form').before(setupFeedback);
  setupFeedback.hidden = false;
  setupFeedback.textContent = message;
  input.focus();
}

function setWorkspace(connected) {
  const appLayout = document.querySelector('#app-layout');
  if (appLayout) appLayout.hidden = !connected;
  workspaceNav.hidden = !connected;
  sessionSummary.hidden = !connected;
  setupIntro.hidden = connected;
  if (connected) pairPanel.hidden = false;
  revokeButton.hidden = connected;
  const binance = document.querySelector('#session-binance');
  binance.textContent = connected ? 'Binance connected' : '';
  binance.dataset.connected = String(connected);
  sessionG2.dataset.connected = 'false';
  sessionG2.textContent = connected ? 'G2 status loading…' : '';
  openView(connected ? 'overview' : 'setup');
  if (!connected) window.dispatchEvent(new CustomEvent('esvane:context-update', { detail: { context: null } }));
  renderOverview();
}

document.querySelectorAll('[data-view], [data-open-view]').forEach(button => {
  button.addEventListener('click', () => {
    const view = button.dataset.view || button.dataset.openView;
    openView(view);
    if (button.dataset.openView) workspaceNav.querySelector('[data-view="' + view + '"]').focus();
    window.scrollTo(0, 0);
  });
});

openRiskSettingsButton.addEventListener('click', () => {
  openSetupFor(maxSpreadInput, 'Configure spread protection before saving a draft.');
});

function renderDraftValue() {
  const values = [draftPriceInput, draftQuantityInput].map(input => input.value.trim());
  if (!values.every(value => value.length <= 40 && /^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value) && /[1-9]/.test(value))) {
    draftNotional.textContent = '—';
    return;
  }
  const decimals = values.reduce((sum, value) => sum + (value.split('.')[1]?.length || 0), 0);
  const product = BigInt(values[0].replace('.', '')) * BigInt(values[1].replace('.', ''));
  const digits = product.toString().padStart(decimals + 1, '0');
  const total = decimals
    ? (digits.slice(0, -decimals) + '.' + digits.slice(-decimals)).replace(/\.?0+$/, '')
    : digits;
  const [whole, fraction] = total.split('.');
  draftNotional.textContent = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') +
    (fraction ? '.' + fraction : '') + ' ' + selectedQuoteAsset;
}

function renderRiskSummary() {
  draftMarket.textContent = selectedBaseAsset + ' / ' + selectedQuoteAsset;
  draftLimits.textContent = savedRiskLimits
    ? 'Max spread: ' + savedRiskLimits.maxSpreadBps + ' bps'
    : 'Not configured';
  openRiskSettingsButton.hidden = Boolean(savedRiskLimits);
  renderDraftValue();
}

function renderOverview() {
  const set = (id, value) => {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  };
  const binance = document.querySelector('#session-binance');
  const bot = document.querySelector('#bot-api-status');
  const personal = document.querySelector('#mtproto-status');
  const signalCount = document.querySelectorAll('#telegram-signals-list .signal-card').length;
  const binanceConnected = binance?.dataset.connected === 'true';
  const g2Connected = sessionG2?.dataset.connected === 'true';
  const botStatus = bot?.textContent?.trim() || 'Unknown';
  const personalStatus = personal?.textContent?.trim() || 'Not connected';
  const telegramConnected = isTelegramConnectorConnected(botStatus) ||
    isTelegramConnectorConnected(personalStatus);
  set('overview-binance-status', binanceConnected ? 'Connected' : 'Not connected');
  set('overview-binance-note', 'Binance Spot Testnet');
  set('overview-g2-status', sessionG2?.textContent || 'G2 status unavailable');
  set('overview-telegram-status', telegramConnected ? 'Connected' : 'Not connected');
  set('overview-telegram-note', 'Bot API: ' + botStatus + ' | Personal: ' + personalStatus);
  set('overview-active-session', selectedSymbol || 'No active market');
  set('overview-active-session-note', 'Market Watch - Spot Testnet');
  const overviewSubtitle = (g2Connected ? 'G2 connected' : 'G2 not paired') +
    ' | Binance ' + (binanceConnected ? 'ready' : 'not connected') +
    ' | ' + signalCount + ' active signals';
  set('workspace-subtitle', overviewSubtitle);
  const workspaceSubtitle = document.querySelector('#workspace-subtitle');
  if (workspaceSubtitle) workspaceSubtitle.dataset.overviewText = overviewSubtitle;
  window.dispatchEvent(new CustomEvent('esvane:overview-update', {
    detail: { selectedSymbol, signalCount, draft: savedDraft || null },
  }));
}

function renderDraftSource() {
  const signal = sourceSignalIdForDraft && telegramUi.getSignal(sourceSignalIdForDraft);
  const name = savedDraft?.source?.name || signal?.sourceName || draftSourceName;
  const fromTelegram = Boolean(name || sourceSignalIdForDraft || savedDraft?.origin === 'TELEGRAM');
  draftSource.textContent = name ? 'Telegram · ' + name : fromTelegram ? 'Telegram' : 'Manual entry';
}

function draftMessage(message, state = 'idle') {
  draftFeedback.textContent = message;
  draftFeedback.dataset.state = state;
}

const draftSaveErrors = {
  ORDER_DRAFT_INVALID: 'Check the price and quantity, then retry.',
  TRADE_INTENT_ALREADY_OPEN: 'A draft is already open. Reload to review it.',
  TRADE_INTENT_NOT_EDITABLE: 'This draft changed on G2. Reload to review its current state.',
  TELEGRAM_SIGNAL_NOT_DRAFTABLE: 'The Telegram signal is no longer available. Refresh the inbox and choose an active signal.',
  TRADE_DRAFT_RATE_LIMITED: 'Wait a moment, then retry.',
};

function updateDraftAfterEdit() {
  renderDraftValue();
  if (savedDraft) {
    tradeDraftStatus.dataset.ready = 'false';
    tradeDraftStatus.textContent = 'Unsaved changes. Save them before opening Trade on G2.';
  }
  if (!draftSaving) draftMessage('');
}

tradeDraftForm.addEventListener('input', updateDraftAfterEdit);

function setDraftSide(side) {
  draftSideInput.value = side;
  draftSideInput.dispatchEvent(new Event('change'));
}

function status(message, state = 'idle') {
  statusText.textContent = message;
  statusPanel.dataset.state = state;
  statusPanel.hidden = !message;
}

async function jsonRequest(path, options = {}) {
  const response = await fetch(apiUrl(path), {
    cache: 'no-store',
    credentials: 'same-origin',
    ...options,
    headers: { Accept: 'application/json', ...(options.headers || {}) },
  });
  let payload = {};
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.error || 'REQUEST_FAILED');
    error.status = response.status;
    throw error;
  }
  return payload;
}

let refreshPromise = null;

async function refreshManagementAccessToken() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = jsonRequest('/api/v1/companion/session/refresh', { method: 'POST' })
    .then((result) => {
      managementAccessToken = result.accessToken;
      return result;
    })
    .finally(() => { refreshPromise = null; });
  return refreshPromise;
}

async function managementRequest(path, options = {}) {
  if (DEMO_MODE) throw new Error('DEMO_READ_ONLY');
  if (!managementAccessToken) await refreshManagementAccessToken();
  const execute = () => jsonRequest(path, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: 'Bearer ' + managementAccessToken,
    },
  });
  try {
    return await execute();
  } catch (error) {
    if (error.status !== 401) throw error;
    managementAccessToken = null;
    await refreshManagementAccessToken();
    return execute();
  }
}

function renderAlerts(rules) {
  alertsList.replaceChildren();
  alertCount.textContent = rules.length + ' / 20';
  if (rules.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-alerts';
    empty.textContent = 'No price alerts configured.';
    alertsList.append(empty);
    return;
  }

  for (const rule of rules) {
    const row = document.createElement('article');
    row.className = 'alert-row' + (rule.enabled ? ' is-enabled' : ' is-disabled');

    const details = document.createElement('div');
    details.className = 'alert-details';
    const title = document.createElement('strong');
    title.textContent = rule.symbol + ' ' + rule.direction;
    const target = document.createElement('span');
    target.textContent = 'Target ' + rule.targetPrice;
    const state = document.createElement('small');
    state.textContent = rule.enabled ? 'On' : 'Off';
    details.append(title, target, state);

    const actions = document.createElement('div');
    actions.className = 'alert-actions';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'small-button';
    toggle.textContent = rule.enabled ? 'Disable' : 'Enable';
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      try {
        await managementRequest('/api/v1/companion/alerts/' + rule.alertId + '/enabled', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: !rule.enabled }),
        });
        await loadSessionSettings();
        status('Price alert updated.', 'success');
      } catch (error) {
        status('Could not update alert: ' + error.message, 'error');
      } finally {
        toggle.disabled = false;
      }
    });

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'small-button remove-button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        await managementRequest('/api/v1/companion/alerts/' + rule.alertId, { method: 'DELETE' });
        await loadSessionSettings();
        status('Price alert removed.', 'success');
      } catch (error) {
        status('Could not remove alert: ' + error.message, 'error');
      } finally {
        remove.disabled = false;
      }
    });

    actions.append(toggle, remove);
    row.append(details, actions);
    alertsList.append(row);
  }
}

function applySettings(settings) {
  selectedSymbol = settings.selectedSymbol;
  selectedSymbolInput.value = selectedSymbol;
  renderAlerts(Array.isArray(settings.alerts) ? settings.alerts : []);
  window.dispatchEvent(new CustomEvent('esvane:market-change', { detail: { symbol: selectedSymbol } }));
  renderOverview();
}

function applyTradeSettings(settings) {
  selectedBaseAsset = settings.baseAsset || 'BASE';
  selectedQuoteAsset = settings.quoteAsset || 'QUOTE';
  tradeQuoteAsset.textContent = selectedQuoteAsset;
  draftQuoteAsset.textContent = selectedQuoteAsset;
  draftBaseAsset.textContent = selectedBaseAsset;
  maxSpreadInput.value = settings.riskLimits?.maxSpreadBps ?? '';
  savedRiskLimits = settings.riskLimits || null;
  renderRiskSummary();
  renderOverview();
}

function renderDevices(devices) {
  devicesList.replaceChildren();
  const paired = Array.isArray(devices) && devices.some(device => !device.revoked);
  sessionG2.textContent = paired ? 'G2 paired' : 'G2 not paired';
  sessionG2.dataset.connected = String(paired);
  window.dispatchEvent(new CustomEvent('esvane:device-update', { detail: { devices: Array.isArray(devices) ? devices : [] } }));
  if (!Array.isArray(devices) || devices.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-alerts';
    empty.textContent = 'No G2 paired.';
    devicesList.append(empty);
    renderOverview();
    return;
  }

  for (const device of devices) {
    const row = document.createElement('article');
    row.className = 'device-row' + (device.tradeEnabled ? ' is-enabled' : '');
    const details = document.createElement('div');
    details.className = 'device-details';
    const title = document.createElement('strong');
    title.textContent = device.label || 'Paired G2';
    const state = document.createElement('span');
    state.textContent = device.revoked
      ? 'G2 session revoked or expired'
      : device.tradeEnabled
        ? 'Trade access enabled'
        : 'Read-only access';
    const expiry = document.createElement('small');
    if (device.tradeEnabled && device.tradeAccessExpiresAt && !device.revoked) {
      expiry.textContent = 'Expires ' + new Date(device.tradeAccessExpiresAt)
        .toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    }
    details.append(title, state, expiry);
    row.append(details);

    if (device.tradeEnabled && !device.revoked) {
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'small-button remove-button';
      revoke.textContent = 'Revoke trade access';
      revoke.addEventListener('click', async () => {
        if (!window.confirm('Revoke order access for this G2? Its read-only session will remain active.')) return;
        revoke.disabled = true;
        try {
          await managementRequest('/api/v1/companion/devices/' + device.deviceId + '/trading-access/revoke', {
            method: 'POST',
          });
          await loadTradingControls();
          status('G2 trade access revoked. Its read-only session remains separate.', 'success');
        } catch (error) {
          status('Could not revoke G2 trade access: ' + error.message, 'error');
        } finally {
          revoke.disabled = false;
        }
      });
      row.append(revoke);
    }
    devicesList.append(row);
  }
  renderOverview();
}

function applyTradeDraft(intent) {
  savedDraft = intent;
  draftSourceName = null;
  currentDraftIntentId = intent?.intentId || null;
  recoverDraft.closest('label').hidden = !intent;
  if (!intent) recoverDraft.checked = false;
  tradeDraftStatus.dataset.ready = String(Boolean(intent && intent.symbol === selectedSymbol));
  if (intent) {
    sourceSignalIdForDraft = intent.sourceSignalId || null;
    setDraftSide(intent.side);
    draftPriceInput.value = intent.price;
    draftQuantityInput.value = intent.quantity;
    createDraftButton.textContent = 'Save changes for G2';
    tradeDraftStatus.textContent = intent.symbol === selectedSymbol
      ? 'Draft saved. Open Trade on G2 to review and confirm.'
      : 'This draft uses ' + intent.symbol + '. Switch to that market in Sessions to edit it.';
    createDraftButton.disabled = intent.symbol !== selectedSymbol;
  } else {
    sourceSignalIdForDraft = null;
    setDraftSide('BUY');
    draftPriceInput.value = '';
    draftQuantityInput.value = '';
    createDraftButton.textContent = 'Save draft for G2';
    createDraftButton.disabled = draftSaving;
    tradeDraftStatus.textContent = 'Save this draft, then open Trade on G2 to review and confirm.';
  }
  renderDraftSource();
  renderDraftValue();
  renderOverview();
}

function prepareDraftFromSignal(signal) {
  if (draftSaving) return;
  openView('drafts');
  if (currentDraftIntentId) {
    draftMessage('A draft is already open. Edit it here or close it on G2 before using another signal.', 'error');
    return;
  }
  if (!signal || signal.status !== 'READY_FOR_ORDER_DRAFT' || !signal.symbol || !signal.side || !signal.entryPrice) {
    draftMessage('This signal is missing order details. Enter them manually.', 'error');
    return;
  }
  if (signal.symbol !== selectedSymbol) {
    pendingSignal = signal;
    selectedSymbolInput.value = signal.symbol;
    openSetupFor(selectedSymbolInput, 'Save ' + signal.symbol + ' as the active market to use this signal.');
    return;
  }
  if (!savedRiskLimits) {
    pendingSignal = signal;
    openSetupFor(maxSpreadInput, 'Configure maximum spread protection for ' + selectedSymbol + ' to use this signal.');
    return;
  }
  sourceSignalIdForDraft = signal.signalId;
  draftSourceName = signal.sourceName;
  pendingSignal = null;
  setupFeedback.hidden = true;
  status('');
  setDraftSide(signal.side);
  draftPriceInput.value = signal.entryPrice;
  draftQuantityInput.value = '';
  renderDraftSource();
  renderDraftValue();
  draftMessage('');
  draftQuantityInput.focus();
}
async function loadTradingControls() {
  const [riskLimits, devices, currentDraft] = await Promise.all([
    managementRequest('/api/v1/companion/trade-settings'),
    managementRequest('/api/v1/companion/devices'),
    managementRequest('/api/v1/companion/trade-intents/current'),
  ]);
  applyTradeSettings(riskLimits);
  renderDevices(devices.devices);
  applyTradeDraft(currentDraft.intent);
}

async function loadCompanionContext() {
  try {
    const context = await managementRequest('/api/v1/companion/session/context');
    window.dispatchEvent(new CustomEvent('esvane:context-update', { detail: { context } }));
    return context;
  } catch (error) {
    window.dispatchEvent(new CustomEvent('esvane:context-update', {
      detail: { context: null, error: error.message },
    }));
    return null;
  }
}

async function loadSessionSettings() {
  const result = await managementRequest('/api/v1/companion/settings');
  applySettings(result);
  await loadCompanionContext();
}

async function loadSettings() {
  await loadSessionSettings();
  try {
    await loadTradingControls();
  } catch (error) {
    sessionG2.textContent = 'G2 status unavailable';
    status('Account settings restored, but trade controls could not load: ' + error.message, 'error');
  }
  try {
    await telegramUi.load();
  } catch (error) {
    status('Account settings restored, but Telegram integrations could not load: ' + error.message, 'error');
  }
  renderOverview();
}

connectForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!auth0AccessToken) {
    status('Sign in with Auth0 before connecting Binance.', 'error');
    return;
  }
  if (!tradeCheck.checked) return;
  connectButton.disabled = true;
  status('Verifying the Spot Testnet key and its Spot trading permission…');

  let credentials = { apiKey: apiKeyInput.value, apiSecret: apiSecretInput.value };

  try {
    const result = await jsonRequest('/api/v1/connections/binance/testnet', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + auth0AccessToken,
      },
      body: JSON.stringify({ ...credentials, acknowledgeNonExecutingTradeCheck: true }),
    });

    setupToken = result.setupToken;
    pairPanel.hidden = false;
    connectPanel.hidden = true;
    accountText.textContent = 'Connected · ' + result.maskedApiKey + ' · SPOT + TRADE verified';

    try {
      const management = await jsonRequest('/api/v1/companion/session', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + setupToken },
      });
      managementAccessToken = management.accessToken;
      settingsPanel.hidden = false;
      setWorkspace(true);
      openView('overview');
      await loadSettings();
      status('Connected. Pair your G2 and configure its selected market and price alerts.', 'success');
    } catch (error) {
      status('Binance connected, but companion settings could not be opened: ' + error.message, 'error');
    }
  } catch (error) {
    const message = error.message === 'LEGACY_CONNECTION_CLAIM_REQUIRED'
      ? 'Your existing Testnet connection must be claimed before adding another connection'
      : error.message;
    status('Connection blocked: ' + message + '. No credentials were saved.', 'error');
  } finally {
    credentials.apiKey = '';
    credentials.apiSecret = '';
    credentials = null;
    apiKeyInput.value = '';
    apiSecretInput.value = '';
    tradeCheck.checked = false;
    connectButton.disabled = false;
  }
});

pairButton.addEventListener('click', async () => {
  const pairingCode = pairCodeInput.value.trim();
  if (!/^\d{8}$/.test(pairingCode)) {
    status('Enter the 8-digit code shown on your G2.', 'error');
    return;
  }

  pairButton.disabled = true;
  try {
    const options = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode, recoverDraft: recoverDraft.checked }),
    };
    const result = !workspaceNav.hidden
      ? await managementRequest('/api/v1/companion/pairing/approve', options)
      : await jsonRequest('/api/v1/pairing/approve', {
          ...options, headers: { ...options.headers, Authorization: 'Bearer ' + setupToken },
        });
    pairCodeInput.value = '';
    recoverDraft.checked = false;
    status('G2 approved. Keep the glasses open while the secure session is delivered.', 'success');
    accountText.textContent = 'Approved · ' + result.deviceLabel + ' · waiting for G2 acknowledgement';
    if (!workspaceNav.hidden) {
      try {
        const devices = await managementRequest('/api/v1/companion/devices');
        renderDevices(devices.devices);
      } catch {
        sessionG2.textContent = 'G2 status unavailable';
      }
    }
  } catch (error) {
    status('Pairing blocked: ' + error.message, 'error');
  } finally {
    pairButton.disabled = false;
  }
});

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const symbol = selectedSymbolInput.value.trim().toUpperCase();
  saveSettingsButton.disabled = true;
  try {
    const result = await managementRequest('/api/v1/companion/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedSymbol: symbol }),
    });
    const marketChanged = selectedSymbol !== result.selectedSymbol;
    applySettings(result);
    if (marketChanged) {
      savedRiskLimits = null;
      maxSpreadInput.value = '';
      if (!savedDraft) applyTradeDraft(null);
      renderRiskSummary();
      await loadTradingControls();
    }
    status('Selected market saved. Previous-market alerts have been disabled.', 'success');
    if (pendingSignal?.symbol === selectedSymbol) prepareDraftFromSignal(pendingSignal);
  } catch (error) {
    status('Could not save market: ' + error.message, 'error');
  } finally {
    saveSettingsButton.disabled = false;
  }
});

alertForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  addAlertButton.disabled = true;
  try {
    await managementRequest('/api/v1/companion/alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: alertDirectionInput.value,
        targetPrice: alertPriceInput.value.trim(),
      }),
    });
    alertPriceInput.value = '';
    await loadSessionSettings();
    status('Price alert saved for ' + selectedSymbol + '.', 'success');
  } catch (error) {
    status('Could not add price alert: ' + error.message, 'error');
  } finally {
    addAlertButton.disabled = false;
  }
});


tradeSettingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  saveTradeSettingsButton.disabled = true;
  try {
    const result = await managementRequest('/api/v1/companion/trade-settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxSpreadBps: Number(maxSpreadInput.value),
      }),
    });
    savedRiskLimits = result.riskLimits;
    maxSpreadInput.value = savedRiskLimits.maxSpreadBps;
    setupFeedback.hidden = true;
    renderRiskSummary();
    status('Spread protection saved for ' + selectedSymbol + '. Orders are checked before G2 preview.', 'success');
    if (pendingSignal?.symbol === selectedSymbol) prepareDraftFromSignal(pendingSignal);
  } catch (error) {
    status('Could not save risk limits: ' + error.message, 'error');
  } finally {
    saveTradeSettingsButton.disabled = false;
  }
});

tradeAccessForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const pairingCode = tradeAccessCodeInput.value.trim();
  if (!/^\d{8}$/.test(pairingCode)) {
    status('Enter the 8-digit trade-access code shown on your G2.', 'error');
    return;
  }
  enableTradeAccessButton.disabled = true;
  try {
    const result = await managementRequest('/api/v1/companion/trading-access/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode }),
    });
    tradeAccessCodeInput.value = '';
    const devices = await managementRequest('/api/v1/companion/devices');
    renderDevices(devices.devices);
    status('Separate G2 trade capability approved for 12 hours. The read-only session was not expanded.', 'success');
  } catch (error) {
    status('Could not enable G2 trade access: ' + error.message, 'error');
  } finally {
    enableTradeAccessButton.disabled = false;
  }
});

tradeDraftForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (draftSaving) return;
  if (savedDraft && savedDraft.symbol !== selectedSymbol) return;
  if (!savedRiskLimits) {
    openSetupFor(maxSpreadInput, 'Configure spread protection before preparing an order draft.');
    return;
  }
  draftSaving = true;
  createDraftButton.disabled = true;
  const draftInputs = [
    draftSideInput, draftPriceInput, draftQuantityInput,
    ...tradeDraftForm.querySelectorAll('.order-side-option'),
  ];
  for (const input of draftInputs) input.disabled = true;
  draftMessage('Saving draft…');
  try {
    const editing = Boolean(currentDraftIntentId);
    const route = editing
      ? '/api/v1/companion/trade-intents/' + currentDraftIntentId
      : '/api/v1/companion/trade-intents';
    const result = await managementRequest(route, {
      method: editing ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: selectedSymbol,
        side: draftSideInput.value,
        price: draftPriceInput.value.trim(),
        quantity: draftQuantityInput.value.trim(),
        ...(!editing && sourceSignalIdForDraft ? { sourceSignalId: sourceSignalIdForDraft } : {}),
      }),
    });
    applyTradeDraft(result.intent);
    draftMessage('');
  } catch (error) {
    draftMessage('Could not save draft. Your entries are still here. ' +
      (draftSaveErrors[error.message] || 'Try again.'), 'error');
  } finally {
    draftSaving = false;
    createDraftButton.disabled = false;
    for (const input of draftInputs) input.disabled = false;
  }
});

async function disconnectAccount() {
  if (!managementAccessToken && !setupToken) {
    status('No active Binance connection is available to disconnect.', 'error');
    return;
  }
  if (!window.confirm('Disconnect this Binance Spot Testnet account and revoke paired G2 and companion sessions?')) return;

  revokeButton.disabled = true;
  disconnectSettingsButton.disabled = true;
  try {
    if (managementAccessToken) {
      await managementRequest('/api/v1/connections/binance/testnet', { method: 'DELETE' });
    } else {
      await jsonRequest('/api/v1/connections/binance/testnet', {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + setupToken },
      });
    }
    setupToken = null;
    managementAccessToken = null;
    pairPanel.hidden = true;
    settingsPanel.hidden = true;
    connectPanel.hidden = false;
    connectForm.hidden = false;
    pendingSignal = null;
    setupFeedback.hidden = true;
    savedRiskLimits = null;
    applyTradeDraft(null);
    setWorkspace(false);
    status('Binance connection, paired G2 sessions and companion access revoked.', 'success');
  } catch (error) {
    status('Could not revoke connection: ' + error.message, 'error');
  } finally {
    revokeButton.disabled = false;
    disconnectSettingsButton.disabled = false;
  }
}

revokeButton.addEventListener('click', disconnectAccount);
disconnectSettingsButton.addEventListener('click', disconnectAccount);

async function restoreCompanionSession() {
  try {
    await refreshManagementAccessToken();
    connectPanel.hidden = true;
    pairPanel.hidden = true;
    settingsPanel.hidden = false;
    setWorkspace(true);
    status('');
    await loadSettings();
    return true;
  } catch {
    managementAccessToken = null;
    connectPanel.hidden = false;
    connectForm.hidden = false;
    return false;
  }
}

async function verifyAuth0Identity() {
  const token = await auth0Client.getTokenSilently();
  const me = await jsonRequest('/api/v1/me', {
    headers: { Authorization: 'Bearer ' + token },
  });
  auth0AccessToken = token;
  identityState = me;
  const profile = await auth0Client.getUser();
  identityText.textContent = profile?.email || profile?.name || me.identitySubject;
  const profileAvatar = document.querySelector('#profile-avatar');
  if (profileAvatar) profileAvatar.textContent = (identityText.textContent.trim()[0] || 'E').toUpperCase();
  authPanel.hidden = true;
  identityPanel.hidden = false;

  if (me.unclaimedActiveConnectionCount > 0) {
    connectPanel.hidden = true;
    claimPanel.hidden = false;
    if (me.legacyConnectionAvailable && me.legacyConnectionClaimAllowed) {
      claimText.textContent = 'Your existing Binance Spot Testnet connection is ready to be assigned to this verified identity. This preserves its existing G2 pairing and encrypted credentials.';
      claimButton.hidden = false;
    } else if (me.legacyConnectionAvailable) {
      claimText.textContent = 'An existing Binance Testnet connection is still unclaimed. The API server must be configured with this exact Auth0 subject before ownership can be transferred: ' + me.identitySubject;
      claimButton.hidden = true;
    } else {
      claimText.textContent = 'Multiple unclaimed Testnet connections were found. Automatic ownership transfer is blocked until they are reconciled.';
      claimButton.hidden = true;
    }
    status('Identity verified. Existing connection ownership needs reconciliation.', 'idle');
    return;
  }

  claimPanel.hidden = true;
  if (me.hasOwnedActiveConnection) {
    connectPanel.hidden = true;
    const restored = await restoreCompanionSession();
    if (!restored) status('Identity verified. Reconnect the Binance Testnet account to restore companion access.', 'idle');
  } else {
    connectPanel.hidden = false;
    connectForm.hidden = false;
    status('Identity verified. Connect your Binance Spot Testnet account.', 'success');
  }
}


function makeDemoSourceCard() {
  const card = document.createElement('article');
  card.className = 'source-card demo-static-card';
  const head = document.createElement('div');
  head.className = 'source-card-head';
  const title = document.createElement('strong');
  title.textContent = 'Demo signal inbox';
  const state = document.createElement('span');
  state.className = 'signal-status';
  state.textContent = 'Monitoring';
  head.append(title, state);
  const meta = document.createElement('div');
  meta.className = 'source-meta';
  meta.textContent = 'private inbox - @esvane_bot';
  const note = document.createElement('p');
  note.className = 'field-note';
  note.textContent = 'Sample source for demo mode. Sign in to link your own Telegram account.';
  card.append(head, meta, note);
  return card;
}

function makeDemoSignalCard(signal) {
  const card = document.createElement('article');
  card.className = 'signal-card demo-static-card';
  const head = document.createElement('div');
  head.className = 'signal-card-head';
  const title = document.createElement('strong');
  title.textContent = signal.sourceName;
  const state = document.createElement('span');
  state.className = 'signal-status';
  state.textContent = 'Ready for draft';
  head.append(title, state);

  const meta = document.createElement('div');
  meta.className = 'signal-meta';
  meta.textContent = signal.timeLabel + ' - demo source';

  const reading = document.createElement('p');
  reading.className = 'signal-reading';
  reading.textContent = signal.side[0] + signal.side.slice(1).toLowerCase() + ' ' + signal.symbol +
    ' at ' + Number(signal.entryPrice).toLocaleString('en-US');

  const details = document.createElement('div');
  details.className = 'signal-fields';
  for (const [label, value] of [
    ['PAIR', signal.symbol], ['SIDE', signal.side], ['ENTRY', signal.entryPrice],
    ['STOP', signal.stopPrice], ['TARGET', signal.target], ['TIMEFRAME', signal.timeframe],
  ]) {
    const field = document.createElement('div');
    field.className = 'signal-field';
    const caption = document.createElement('small');
    caption.textContent = label;
    const content = document.createElement('strong');
    content.textContent = value;
    field.append(caption, content);
    details.append(field);
  }

  const original = document.createElement('details');
  original.className = 'signal-original';
  const summary = document.createElement('summary');
  summary.textContent = 'Original message';
  const excerpt = document.createElement('p');
  excerpt.className = 'signal-excerpt';
  excerpt.textContent = signal.excerpt;
  original.append(summary, excerpt);
  card.append(head, meta, reading, details, original);
  return card;
}

function lockDemoMutations() {
  const selectors = [
    '#settings-form input', '#settings-form select', '#settings-form button',
    '#trade-settings-form input', '#trade-settings-form select', '#trade-settings-form button',
    '#alert-form input', '#alert-form select', '#alert-form button',
    '#trade-access-form input', '#trade-access-form button',
    '#trade-draft-form input', '#trade-draft-form select', '#trade-draft-form button',
    '#devices-list button', '#sources-view button', '#alerts-list button',
    '#disconnect-settings-button'
  ];
  document.querySelectorAll(selectors.join(',')).forEach((element) => {
    if (!element.matches('[data-view], [data-open-view]')) element.disabled = true;
  });
}

function initializeDemoMode() {
  document.body.classList.add('demo-mode');
  authPanel.hidden = true;
  claimPanel.hidden = true;
  connectPanel.hidden = true;
  pairPanel.hidden = true;
  settingsPanel.hidden = false;
  identityPanel.hidden = false;
  identityText.textContent = 'Demo workspace';
  logoutButton.textContent = 'Sign in';
  logoutButton.addEventListener('click', () => { window.location.href = '/setup'; });
  const profileAvatar = document.querySelector('#profile-avatar');
  if (profileAvatar) profileAvatar.textContent = 'D';

  setWorkspace(true);
  pairPanel.hidden = true;

  const demoBadge = document.createElement('p');
  demoBadge.className = 'demo-badge';
  demoBadge.textContent = 'DEMO / SAMPLE ACCOUNT DATA';
  document.querySelector('.workspace-header-copy')?.append(demoBadge);
  const sidebarFoot = document.querySelector('.sidebar-foot span:last-child');
  if (sidebarFoot) sidebarFoot.textContent = 'DEMO - BINANCE SPOT TESTNET';

  const now = Date.now();
  applySettings({
    selectedSymbol: 'BTCUSDT',
    alerts: [
      { alertId: 'demo-alert-high', symbol: 'BTCUSDT', direction: 'ABOVE', targetPrice: '70000', enabled: true },
      { alertId: 'demo-alert-low', symbol: 'BTCUSDT', direction: 'BELOW', targetPrice: '62000', enabled: true },
    ],
  });
  applyTradeSettings({
    baseAsset: 'BTC',
    quoteAsset: 'USDT',
    riskLimits: { maxSpreadBps: 25 },
  });
  renderDevices([{
    deviceId: 'demo-g2-simulator',
    label: 'Even Realities G2 Simulator',
    revoked: false,
    tradeEnabled: true,
    tradeAccessExpiresAt: new Date(now + 8 * 60 * 60 * 1000).toISOString(),
    lastSeenAt: new Date(now - 55 * 1000).toISOString(),
  }]);

  const botStatus = document.querySelector('#bot-api-status');
  const botNextStep = document.querySelector('#bot-next-step');
  const mtprotoStatus = document.querySelector('#mtproto-status');
  const botLinkButton = document.querySelector('#bot-link-button');
  const botRefreshButton = document.querySelector('#bot-refresh-button');
  if (botStatus) botStatus.textContent = 'Linked - @esvane_bot';
  if (botNextStep) botNextStep.textContent = 'Demo source connected. Sign in to link your own Telegram inbox and channels.';
  if (mtprotoStatus) mtprotoStatus.textContent = 'Optional - disabled by privacy policy';
  if (botLinkButton) botLinkButton.hidden = true;
  if (botRefreshButton) botRefreshButton.disabled = true;

  const sources = document.querySelector('#bot-sources-list');
  if (sources) sources.replaceChildren(makeDemoSourceCard());

  const demoSignals = [
    {
      sourceName: 'Demo signal inbox', symbol: 'BTCUSDT', side: 'BUY', entryPrice: '65000',
      stopPrice: '64000', target: '68000', timeframe: '15m', timeLabel: '2 min ago',
      excerpt: 'BUY BTCUSDT ENTRY: 65000 SL: 64000 TP1: 68000',
    },
    {
      sourceName: 'Market Watch', symbol: 'ETHUSDT', side: 'SELL', entryPrice: '3480',
      stopPrice: '3540', target: '3350', timeframe: '1h', timeLabel: '18 min ago',
      excerpt: 'SELL ETHUSDT ENTRY: 3480 SL: 3540 TP1: 3350',
    },
  ];
  const signalList = document.querySelector('#telegram-signals-list');
  if (signalList) signalList.replaceChildren(...demoSignals.map(makeDemoSignalCard));
  const signalCount = document.querySelector('#telegram-signal-count');
  if (signalCount) signalCount.textContent = demoSignals.length + ' signals';

  applyTradeDraft({
    intentId: 'demo-intent',
    sourceSignalId: 'demo-signal-btc',
    symbol: 'BTCUSDT',
    side: 'BUY',
    price: '65000',
    quantity: '0.050',
    status: 'AWAITING_G2_CONFIRMATION',
    origin: 'TELEGRAM',
    source: { name: 'Demo signal inbox' },
  });

  const context = {
    baseAsset: 'BTC',
    quoteAsset: 'USDT',
    account: {
      base: { asset: 'BTC', free: '0.6842', locked: '0.0200' },
      quote: { asset: 'USDT', free: '18420.72', locked: '250.00' },
      balances: [
        { asset: 'USDT', displayAsset: 'USDT', free: '18420.72', locked: '250.00' },
        { asset: 'BTC', displayAsset: 'BTC', free: '0.6842', locked: '0.0200' },
        { asset: 'ETH', displayAsset: 'ETH', free: '4.6200', locked: '0' },
        { asset: 'SOL', displayAsset: 'SOL', free: '128.4000', locked: '8.0000' },
      ],
    },
    activity: {
      openOrders: [
        {
          symbol: 'BTCUSDT', side: 'SELL', type: 'LIMIT', price: '69150',
          originalQuantity: '0.150', status: 'NEW', time: now - 11 * 60 * 1000,
        },
      ],
      recentFills: [
        {
          symbol: 'BTCUSDT', side: 'BUY', price: '64820', quantity: '0.120',
          commission: '0.00012', commissionAsset: 'BTC', time: now - 26 * 60 * 1000,
        },
        {
          symbol: 'ETHUSDT', side: 'BUY', price: '3412.50', quantity: '1.25',
          commission: '0.00125', commissionAsset: 'ETH', time: now - 74 * 60 * 1000,
        },
      ],
    },
  };
  window.dispatchEvent(new CustomEvent('esvane:context-update', { detail: { context } }));
  const overviewFootnote = document.querySelector('.overview-footnote');
  if (overviewFootnote) {
    overviewFootnote.textContent = 'Market charts use public Binance Spot Testnet data. Account balances, orders and activity are sample demo figures.';
  }
  const overviewBattery = document.querySelector('#overview-battery-value');
  if (overviewBattery) overviewBattery.textContent = '78%';
  pairPanel.hidden = true;
  pairPanel.style.display = 'none';
  renderOverview();
  lockDemoMutations();
  status('Demo mode - sample account and Telegram data. Market charts use public Binance Spot Testnet data. Changes are disabled.', 'idle');
  openView('overview');
}

async function initializeAuth0() {
  if (!AUTH0_CONFIG || !AUTH0_CONFIG.enabled) {
    loginButton.disabled = true;
    status('Auth0 is not configured for this deployment yet.', 'error');
    return;
  }
  auth0Client = new Auth0Client({
    domain: AUTH0_CONFIG.domain,
    clientId: AUTH0_CONFIG.clientId,
    cacheLocation: 'memory',
    authorizationParams: {
      audience: AUTH0_CONFIG.audience,
      scope: 'openid profile email',
      redirect_uri: window.location.origin + '/setup',
    },
  });

  loginButton.addEventListener('click', async () => {
    loginButton.disabled = true;
    try {
      await auth0Client.loginWithRedirect();
    } catch (error) {
      status('Could not start Auth0 login: ' + error.message, 'error');
      loginButton.disabled = false;
    }
  });

  logoutButton.addEventListener('click', async () => {
    logoutButton.disabled = true;
    try {
      await jsonRequest('/api/v1/companion/session', { method: 'DELETE' });
    } catch {}
    auth0AccessToken = null;
    setupToken = null;
    managementAccessToken = null;
    identityState = null;
    await auth0Client.logout({
      logoutParams: { returnTo: window.location.origin + '/setup' },
    });
  });

  claimButton.addEventListener('click', async () => {
    claimButton.disabled = true;
    let ownershipClaimed = false;
    try {
      const claimed = await jsonRequest('/api/v1/connections/binance/testnet/claim-legacy', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + auth0AccessToken },
      });
      ownershipClaimed = true;
      setupToken = claimed.setupToken;
      if (!setupToken) throw new Error('CLAIM_SETUP_TOKEN_MISSING');

      const management = await jsonRequest('/api/v1/companion/session', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + setupToken },
      });
      managementAccessToken = management.accessToken;
      claimPanel.hidden = true;
      connectPanel.hidden = true;
      pairPanel.hidden = true;
      settingsPanel.hidden = false;
      setWorkspace(true);
      await loadSettings();
      status('Existing Binance Testnet connection claimed. Companion access restored; your G2 session remains active.', 'success');
    } catch (error) {
      status(ownershipClaimed
        ? 'Connection ownership was claimed, but companion access needs recovery: ' + error.message
        : 'Ownership claim blocked: ' + error.message, 'error');
    } finally {
      claimButton.disabled = false;
    }
  });

  try {
    status('Checking your Esvane session…');
    if (new URLSearchParams(window.location.search).has('code')) {
      await auth0Client.handleRedirectCallback();
      window.history.replaceState({}, document.title, window.location.pathname);
    }
    if (await auth0Client.isAuthenticated()) {
      await verifyAuth0Identity();
    } else {
      authPanel.hidden = false;
      status('');
    }
  } catch (error) {
    auth0AccessToken = null;
    authPanel.hidden = false;
    identityPanel.hidden = true;
    status('Sign-in verification failed: ' + error.message, 'error');
  }
}

if (DEMO_MODE) initializeDemoMode();
else initializeAuth0();
