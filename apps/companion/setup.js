import { Auth0Client } from '@auth0/auth0-spa-js';
import { createTelegramUi } from './telegram-ui.js';

const AUTH0_CONFIG = __AUTH0_CONFIG__;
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
const maxOrderNotionalInput = document.querySelector('#max-order-notional');
const saveTradeSettingsButton = document.querySelector('#save-trade-settings-button');
const tradeQuoteAsset = document.querySelector('#trade-quote-asset');
const notionalAsset = document.querySelector('#notional-asset');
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
const telegramUi = createTelegramUi({ managementRequest, status, onUseSignal: prepareDraftFromSignal });

function status(message, state = 'idle') {
  statusText.textContent = message;
  statusPanel.dataset.state = state;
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
    state.textContent = rule.enabled ? 'ENABLED · ACTIVE SESSION ONLY' : 'DISABLED';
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
        await loadSettings();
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
        await loadSettings();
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
}

function applyTradeSettings(settings) {
  selectedBaseAsset = settings.baseAsset || 'BASE';
  selectedQuoteAsset = settings.quoteAsset || 'QUOTE';
  tradeQuoteAsset.textContent = selectedQuoteAsset;
  notionalAsset.textContent = selectedQuoteAsset;
  draftQuoteAsset.textContent = selectedQuoteAsset;
  draftBaseAsset.textContent = selectedBaseAsset;
  maxSpreadInput.value = settings.riskLimits?.maxSpreadBps ?? '';
  maxOrderNotionalInput.value = settings.riskLimits?.maxOrderNotional ?? '';
}

function renderDevices(devices) {
  devicesList.replaceChildren();
  if (!Array.isArray(devices) || devices.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-alerts';
    empty.textContent = 'No paired G2 device is registered to this Binance connection.';
    devicesList.append(empty);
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
        ? 'Separate trade capability enabled'
        : 'Read-only G2 session · trade access disabled';
    const expiry = document.createElement('small');
    expiry.textContent = device.tradeEnabled && device.tradeAccessExpiresAt
      ? 'TRADE ACCESS UNTIL ' + new Date(device.tradeAccessExpiresAt).toLocaleString()
      : 'NO ORDER-WRITE ACCESS';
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
}

function applyTradeDraft(intent) {
  currentDraftIntentId = intent?.intentId || null;
  if (intent) {
    draftSideInput.value = intent.side;
    draftPriceInput.value = intent.price;
    draftQuantityInput.value = intent.quantity;
    createDraftButton.textContent = 'Update draft for G2 review';
    tradeDraftStatus.textContent = 'OPEN DRAFT · ' + intent.side + ' ' + intent.symbol + ' LIMIT GTC.' +
      (intent.origin === 'TELEGRAM' ? ' TELEGRAM SOURCE LINKED.' : '') +
      ' Editing invalidates any existing G2 preview.';
  } else {
    draftPriceInput.value = '';
    draftQuantityInput.value = '';
    createDraftButton.textContent = 'Create draft for G2 review';
    tradeDraftStatus.textContent = 'No open order draft. The G2 must review the complete preview before any order is sent.';
  }
}

function prepareDraftFromSignal(signal) {
  if (currentDraftIntentId) {
    status('An order draft is already open. Update or close it before preparing another signal.', 'error');
    return;
  }
  if (!signal || signal.status !== 'READY_FOR_ORDER_DRAFT' || !signal.symbol || !signal.side || !signal.entryPrice) {
    status('This signal does not contain enough explicit values to seed a draft.', 'error');
    return;
  }
  if (signal.symbol !== selectedSymbol) {
    selectedSymbolInput.value = signal.symbol;
    tradeDraftStatus.textContent = 'SIGNAL PAIR ' + signal.symbol + ' · Save this as the active market, then configure its risk limits before creating a draft.';
    status('This signal uses ' + signal.symbol + '. Save it as the active market first; risk limits are market-specific.', 'idle');
    return;
  }
  if (!maxSpreadInput.value || !maxOrderNotionalInput.value.trim()) {
    status('Configure and save both risk limits for ' + selectedSymbol + ' before creating a signal-based draft.', 'error');
    return;
  }
  sourceSignalIdForDraft = signal.signalId;
  draftSideInput.value = signal.side;
  draftPriceInput.value = signal.entryPrice;
  draftQuantityInput.value = '';
  tradeDraftStatus.textContent = 'TELEGRAM SOURCE LINKED · ' + signal.sourceName + ' · Add the quantity yourself. No order has been sent.';
  tradeDraftForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
  draftQuantityInput.focus();
  status('Explicit signal values copied into the draft. Review and edit every field, then create the draft.', 'success');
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

async function loadSettings() {
  const result = await managementRequest('/api/v1/companion/settings');
  applySettings(result);
  try {
    await loadTradingControls();
  } catch (error) {
    status('Account settings restored, but trade controls could not load: ' + error.message, 'error');
  }
  try {
    await telegramUi.load();
  } catch (error) {
    status('Account settings restored, but Telegram integrations could not load: ' + error.message, 'error');
  }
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
  if (!setupToken) {
    status('Reconnect your Spot Testnet account to create a fresh G2 pairing approval.', 'error');
    return;
  }
  const pairingCode = pairCodeInput.value.trim();
  if (!/^\d{8}$/.test(pairingCode)) {
    status('Enter the 8-digit code shown on your G2.', 'error');
    return;
  }

  pairButton.disabled = true;
  try {
    const result = await jsonRequest('/api/v1/pairing/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + setupToken },
      body: JSON.stringify({ pairingCode }),
    });
    pairCodeInput.value = '';
    status('G2 approved. Keep the glasses open while the secure session is delivered.', 'success');
    accountText.textContent = 'Approved · ' + result.deviceLabel + ' · waiting for G2 acknowledgement';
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
    applySettings(result);
    status('Selected market saved. Previous-market alerts have been disabled.', 'success');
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
    await loadSettings();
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
        maxOrderNotional: maxOrderNotionalInput.value.trim(),
      }),
    });
    maxSpreadInput.value = result.riskLimits.maxSpreadBps;
    maxOrderNotionalInput.value = result.riskLimits.maxOrderNotional;
    status('Risk limits saved for ' + selectedSymbol + '. Both are required before G2 preview.', 'success');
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
    await loadTradingControls();
    status('Separate G2 trade capability approved for 12 hours. The read-only session was not expanded.', 'success');
  } catch (error) {
    status('Could not enable G2 trade access: ' + error.message, 'error');
  } finally {
    enableTradeAccessButton.disabled = false;
  }
});

tradeDraftForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!maxSpreadInput.value || !maxOrderNotionalInput.value.trim()) {
    status('Save both risk limits before preparing an order draft.', 'error');
    return;
  }
  createDraftButton.disabled = true;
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
    currentDraftIntentId = result.intent.intentId;
    sourceSignalIdForDraft = null;
    await loadTradingControls();
    status(editing
      ? 'Draft updated. Any previous G2 preview was invalidated; review the new parameters on G2.'
      : 'Order draft created. Open Trade on your G2 to inspect the exact LIMIT order and decide whether to confirm.',
      'success');
  } catch (error) {
    status('Could not create order draft: ' + error.message, 'error');
  } finally {
    createDraftButton.disabled = false;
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
    pairPanel.hidden = true;
    settingsPanel.hidden = true;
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
    await loadSettings();
    status('Private companion session restored for the verified Esvane account.', 'success');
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
    if (new URLSearchParams(window.location.search).has('code')) {
      await auth0Client.handleRedirectCallback();
      window.history.replaceState({}, document.title, window.location.pathname);
    }
    if (await auth0Client.isAuthenticated()) {
      await verifyAuth0Identity();
    } else {
      authPanel.hidden = false;
      status('Sign in with Auth0 to manage your Esvane account.', 'idle');
    }
  } catch (error) {
    auth0AccessToken = null;
    authPanel.hidden = false;
    identityPanel.hidden = true;
    status('Sign-in verification failed: ' + error.message, 'error');
  }
}

initializeAuth0();
