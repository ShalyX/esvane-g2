import {
  waitForEvenAppBridge,
  TextContainerProperty,
  TextContainerUpgrade,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  StartUpPageCreateResult,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  OsEventTypeList,
  validateEvenHubPageContainer,
} from '@evenrealities/even_hub_sdk';
import { buildScreenPage, SCREEN_ORDER } from './screens.js';
import { evaluateForegroundAlerts } from './alerts.js';
import { resolveEvenHubEvent } from './event-routing.js';
import { tradePreviewExpired } from './input-routing.js';

const configuredApiBase = import.meta.env.VITE_API_BASE_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8787' : '');
if (!configuredApiBase) throw new Error('G2_API_BASE_URL_REQUIRED_FOR_PRODUCTION_BUILD');
const API_BASE = configuredApiBase.replace(/\/$/, '');
const SESSION_KEY = 'spot_guard_g2_session';
const PAIRING_KEY = 'spot_guard_pending_pairing';
const POLL_INTERVAL_MS = 5000;
const MAX_BACKOFF_MS = 30000;

const bridge = await waitForEvenAppBridge();
const startupText = new TextContainerProperty({
  xPosition: 24,
  yPosition: 16,
  width: 528,
  height: 256,
  containerID: 1,
  containerName: 'main',
  content: 'ESVANE\nSECURE SESSION\n\nSTARTING...',
  textColor: 4,
  borderWidth: 0,
  borderColor: 0,
  borderRadius: 0,
  paddingLength: 0,
  isEventCapture: 1,
});
const startupPage = new CreateStartUpPageContainer({
  containerTotalNum: 1,
  textObject: [startupText],
});
const startupValidation = validateEvenHubPageContainer(startupPage);
if (!startupValidation.valid) throw new Error('G2_LAYOUT_INVALID: ' + startupValidation.code);
const startupResult = await bridge.createStartUpPageContainer(startupPage);
let displayReady = startupResult === StartUpPageCreateResult.success;

// Simulator hot reload may preserve the first page; rebuild is a development-only recovery path.
if (!displayReady && import.meta.env.DEV && startupResult === StartUpPageCreateResult.invalid) {
  displayReady = await bridge.rebuildPageContainer(new RebuildPageContainer({
    containerTotalNum: 1,
    textObject: [startupText],
  }));
  console.warn('[G2] existing simulator page recovered by rebuild:', displayReady);
}
if (!displayReady) {
  document.querySelector('#app').textContent = 'G2 display startup failed: ' + startupResult + '. Relaunch the simulator.';
  throw new Error('G2_DISPLAY_START_FAILED_' + startupResult);
}
console.log('[G2] display startup OK');

let pageKind = 'startup';
let pageScreen = null;
let pageHidesSparkline = null;
let pageCaptureName = null;
let lastTextContent = new Map();
let lastSparklineSignature = null;
let sparklineFailed = false;
let renderBusy = false;
let renderPending = false;

let sessionToken = null;
let sessionInfo = null;
let lastSessionCheckAt = 0;
let context = null;
let contextReceivedAt = 0;
let signalState = { status: 'OFFLINE', items: [], receivedAt: 0 };
let activeScreen = 'SESSION';
// A newly launched Even Hub app is foreground by definition; native foreground events pause/resume polling.
let isForeground = true;
let pollTimer = null;
let pollInFlight = false;
let pollRequested = false;
let pollDelayMs = POLL_INTERVAL_MS;
let pairingTimer = null;
let tradeCapabilityTimer = null;
let tradeCapabilityToken = null;
let tradeCapabilityChallenge = null;
let tradeCapabilityPollInFlight = false;
let pendingTradeConfirmation = null;
let tradeState = { status: 'NEEDS_ACCESS', message: 'SEPARATE G2 TRADE ACCESS IS DISABLED' };
let menuOverlayOpen = false;
let pairingRequestInFlight = false;
let pairingGeneration = 0;
let sessionRepairInFlight = false;
let lastNavigationInputAt = 0;

let previousObservation = null;
let alertStates = new Map();
let alertBanner = null;
let alertBannerExpiresAt = 0;
let currentSymbol = null;

const viewState = {
  depthOffset: 0,
  accountOffset: 0,
  activityOffset: 0,
  alertOffset: 0,
  signalOffset: 0,
};

function makeStatusPage(content) {
  return new RebuildPageContainer({
    containerTotalNum: 1,
    textObject: [new TextContainerProperty({
      xPosition: 24,
      yPosition: 16,
      width: 528,
      height: 256,
      containerID: 1,
      containerName: 'main',
      content,
      textColor: 4,
      borderWidth: 0,
      borderColor: 0,
      borderRadius: 0,
      paddingLength: 0,
      isEventCapture: 1,
    })],
  });
}

async function showStatus(content) {
  const page = makeStatusPage(content);
  const validation = validateEvenHubPageContainer(page);
  if (!validation.valid) throw new Error('G2_STATUS_LAYOUT_INVALID: ' + validation.code);
  const rebuilt = await bridge.rebuildPageContainer(page);
  if (!rebuilt) throw new Error('G2_STATUS_PAGE_REBUILD_FAILED');
  pageKind = 'status';
  pageScreen = null;
  pageHidesSparkline = null;
  pageCaptureName = null;
  lastTextContent = new Map([[1, content]]);
  lastSparklineSignature = null;
}

function ageContextForDisplay(source) {
  if (!source) return null;
  const elapsed = Math.max(0, Date.now() - contextReceivedAt);
  const freshness = {};
  for (const [key, maxAge] of [['market', 5000], ['account', 30000], ['activity', 30000]]) {
    const item = source.freshness?.[key];
    if (!item) continue;
    const ageMs = Number.isFinite(item.ageMs) ? item.ageMs + elapsed : null;
    let status = item.status;
    if (status === 'LIVE' && Number.isFinite(ageMs) && ageMs > maxAge) status = 'STALE';
    freshness[key] = { ...item, ageMs, status };
  }
  return { ...source, freshness };
}

function currentViewState() {
  return {
    ...viewState,
    alertStates,
    alertBanner: Date.now() < alertBannerExpiresAt ? alertBanner : null,
    signals: signalState,
    trade: tradeState,
    hideSparkline: sparklineFailed || !Array.isArray(context?.market?.sparkline) ||
      context.market.sparkline.length === 0,
  };
}

function sparklineSignature(samples) {
  if (!Array.isArray(samples)) return '';
  return samples.map((sample) => String(sample.time) + ':' + String(sample.close)).join('|');
}

async function renderCurrentScreen() {
  if (!context || !isForeground) return;
  expireTradePreview();
  if (renderBusy) {
    renderPending = true;
    return;
  }
  renderBusy = true;
  try {
    do {
      renderPending = false;
      const displayContext = ageContextForDisplay(context);
      const state = currentViewState();
      const built = buildScreenPage(activeScreen, displayContext, state);
      const captureName = built.page.textObject.find((item) => item.isEventCapture === 1)?.containerName || null;
      const validation = validateEvenHubPageContainer(built.page);
      if (!validation.valid) throw new Error('G2_SCREEN_LAYOUT_INVALID_' + validation.code);

      const mustRebuild = pageKind !== 'screens' ||
        pageScreen !== activeScreen ||
        pageHidesSparkline !== state.hideSparkline ||
        pageCaptureName !== captureName;

      if (mustRebuild) {
        const rebuilt = await bridge.rebuildPageContainer(built.page);
        if (!rebuilt) throw new Error('G2_SCREEN_REBUILD_FAILED_' + activeScreen);
        pageKind = 'screens';
        pageScreen = activeScreen;
        pageHidesSparkline = state.hideSparkline;
        pageCaptureName = captureName;
        lastTextContent = new Map(built.page.textObject.map((item) => [item.containerID, item.content]));
        lastSparklineSignature = null;
      } else {
        let needsRebuild = false;
        for (const item of built.page.textObject) {
          if (lastTextContent.get(item.containerID) === item.content) continue;
          const updated = await bridge.textContainerUpgrade(new TextContainerUpgrade({
            containerID: item.containerID,
            containerName: item.containerName,
            content: item.content,
            textColor: item.textColor,
          }));
          if (!updated) {
            needsRebuild = true;
            break;
          }
          lastTextContent.set(item.containerID, item.content);
        }
        if (needsRebuild) {
          const rebuilt = await bridge.rebuildPageContainer(built.page);
          if (!rebuilt) throw new Error('G2_SCREEN_REBUILD_FAILED_' + activeScreen);
          lastTextContent = new Map(built.page.textObject.map((item) => [item.containerID, item.content]));
          pageCaptureName = captureName;
          lastSparklineSignature = null;
        }
      }

      if (built.hasSparkline) {
        const signature = sparklineSignature(context.market?.sparkline);
        if (signature && signature !== lastSparklineSignature) {
          const result = await bridge.updateImageRawData(new ImageRawDataUpdate({
            containerID: 9,
            containerName: 'sparkline',
            imageData: built.sparklineData,
          }));
          if (result !== ImageRawDataUpdateResult.success) {
            console.warn('[G2] sparkline image update failed:', result);
            sparklineFailed = true;
            pageKind = 'status';
            renderPending = true;
          } else {
            lastSparklineSignature = signature;
          }
        }
      }
    } while (renderPending);
  } catch (error) {
    console.error('[G2] screen render failed:', error);
    try {
      await showStatus('DISPLAY UPDATE UNAVAILABLE\n\nCHECK CONNECTION\nDOUBLE-TAP TO RETRY');
    } catch (statusError) {
      console.error('[G2] status fallback failed:', statusError);
    }
  } finally {
    renderBusy = false;
  }
}

async function request(path, options = {}) {
  const response = await fetch(API_BASE + path, {
    cache: 'no-store',
    ...options,
    headers: { Accept: 'application/json', ...(options.headers || {}) },
  });
  let payload = {};
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.error || 'BACKEND_ERROR');
    error.status = response.status;
    throw error;
  }
  return payload;
}


function tradeHeaders(extra = {}) {
  return { ...(tradeCapabilityToken ? { Authorization: 'Bearer ' + tradeCapabilityToken } : {}), ...extra };
}

function stopTradeCapabilityPolling() {
  if (tradeCapabilityTimer !== null) clearTimeout(tradeCapabilityTimer);
  tradeCapabilityTimer = null;
}

function scheduleTradeCapabilityPoll(delayMs = 2000) {
  stopTradeCapabilityPolling();
  if (!tradeCapabilityChallenge || !isForeground) return;
  tradeCapabilityTimer = setTimeout(() => { void pollTradeCapabilityChallenge(); }, delayMs);
}

async function startTradeCapabilityChallenge() {
  if (!sessionToken) {
    tradeState = { status: 'NEEDS_ACCESS', message: 'PAIR THIS G2 BEFORE ENABLING TRADE ACCESS' };
    await renderCurrentScreen();
    return;
  }
  if (tradeCapabilityChallenge || tradeCapabilityPollInFlight) return;
  try {
    tradeState = { status: 'WAITING_APPROVAL', message: 'REQUESTING ONE-TIME PHONE APPROVAL' };
    await renderCurrentScreen();
    const challenge = await request('/api/v1/session/trade-capability/challenges', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    tradeCapabilityChallenge = challenge;
    tradeState = {
      status: 'WAITING_APPROVAL',
      code: challenge.pairingCode,
      message: 'ENTER THIS CODE IN THE PHONE COMPANION',
    };
    await renderCurrentScreen();
    scheduleTradeCapabilityPoll(1000);
  } catch (error) {
    tradeState = {
      status: 'NEEDS_ACCESS',
      message: error.message === 'G2_DEVICE_NOT_REGISTERED'
        ? 'G2 DEVICE REGISTRATION REQUIRED'
        : 'TRADE ACCESS REQUEST FAILED · TAP TO RETRY',
    };
    await renderCurrentScreen();
  }
}

async function pollTradeCapabilityChallenge() {
  if (!tradeCapabilityChallenge || tradeCapabilityPollInFlight || !isForeground) return;
  tradeCapabilityPollInFlight = true;
  try {
    const result = await request('/api/v1/session/trade-capability/challenges/' + tradeCapabilityChallenge.challengeId, {
      headers: { 'X-Pairing-Poll-Token': tradeCapabilityChallenge.pollToken },
    });
    if (result.status === 'PENDING') {
      scheduleTradeCapabilityPoll(2000);
      return;
    }
    if (result.status === 'APPROVED' && result.capabilityToken) {
      tradeCapabilityToken = result.capabilityToken;
      await request('/api/v1/session/trade-capability/challenges/' + tradeCapabilityChallenge.challengeId + '/ack', {
        method: 'POST',
        headers: { 'X-Pairing-Poll-Token': tradeCapabilityChallenge.pollToken },
      });
      tradeCapabilityChallenge = null;
      stopTradeCapabilityPolling();
      tradeState = { status: 'NO_DRAFT', message: 'G2 TRADE ACCESS ENABLED · CHECKING FOR A DRAFT' };
      await refreshTradeState();
      return;
    }
    if (result.status === 'EXPIRED' || result.status === 'DELIVERED') {
      tradeCapabilityChallenge = null;
      tradeState = { status: 'NEEDS_ACCESS', message: 'TRADE ACCESS REQUEST EXPIRED · TAP TO REQUEST AGAIN' };
      await renderCurrentScreen();
      return;
    }
  } catch (error) {
    if (error.status === 401 || error.status === 404) {
      tradeCapabilityChallenge = null;
      tradeState = { status: 'NEEDS_ACCESS', message: 'TRADE ACCESS REQUEST INVALID · TAP TO RETRY' };
      await renderCurrentScreen();
    } else {
      console.warn('[G2] trade capability poll unavailable:', error.message);
      scheduleTradeCapabilityPoll(3000);
    }
  } finally {
    tradeCapabilityPollInFlight = false;
  }
}

async function refreshTradeState() {
  if (!tradeCapabilityToken) {
    tradeState = { status: 'NEEDS_ACCESS', message: 'SEPARATE G2 TRADE ACCESS IS DISABLED' };
    await renderCurrentScreen();
    return;
  }
  try {
    const current = await request('/api/v1/trade-intents/current', { headers: tradeHeaders() });
    if (current.intent) {
      const preview = await request('/api/v1/trade-intents/' + current.intent.intentId + '/preview', {
        method: 'POST',
        headers: tradeHeaders(),
      });
      tradeState = {
        status: 'PREVIEW_READY',
        intent: current.intent,
        preview,
        message: 'REVIEW EVERY FIELD · TESTNET ONLY',
      };
      const expiry = Date.parse(preview.expiresAt);
      if (Number.isFinite(expiry)) {
        setTimeout(() => {
          if (tradeState.preview === preview && expireTradePreview() && activeScreen === 'TRADE') {
            void renderCurrentScreen();
          }
        }, Math.max(0, expiry - Date.now()) + 1);
      }
      await renderCurrentScreen();
      return;
    }

    const orders = await request('/api/v1/orders', { headers: tradeHeaders() });
    const latest = orders.orders?.[0] || null;
    if (latest) {
      const uncertain = ['SUBMITTING', 'SUBMISSION_UNKNOWN', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN'].includes(latest.status);
      tradeState = {
        status: uncertain ? 'SUBMISSION_UNKNOWN' : 'ORDER_RESULT',
        order: latest,
        message: uncertain ? 'ORDER STATE UNCERTAIN · RECONCILE WITH BINANCE' : 'PROVIDER ORDER STATUS · ' + latest.status,
      };
    } else {
      tradeState = { status: 'NO_DRAFT', message: 'CREATE A LIMIT DRAFT IN THE PHONE COMPANION' };
    }
    await renderCurrentScreen();
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      tradeCapabilityToken = null;
      pendingTradeConfirmation = null;
      tradeState = { status: 'NEEDS_ACCESS', message: 'G2 TRADE ACCESS REVOKED OR EXPIRED · REAUTHORIZE ON PHONE' };
    } else {
      tradeState = {
        status: 'BLOCKED',
        message: error.message === 'TRADE_RISK_CHECK_FAILED'
          ? 'RISK CHECK FAILED · REVIEW LIMITS OR MARKET'
          : 'TRADE DATA UNAVAILABLE · NO ORDER WAS SENT',
      };
    }
    await renderCurrentScreen();
  }
}

function newTradeIdempotencyKey() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return 'g2-' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function expireTradePreview() {
  if (tradeState.status !== 'PREVIEW_READY' || !tradePreviewExpired(tradeState.preview)) return false;
  tradeState = {
    status: 'INVALIDATED',
    intent: tradeState.intent,
    message: 'PREVIEW EXPIRED · NO ORDER WAS SENT',
  };
  return true;
}

async function confirmTradePreview() {
  if (expireTradePreview()) {
    await renderCurrentScreen();
    return;
  }
  if (!tradeCapabilityToken || tradeState.status !== 'PREVIEW_READY' || !tradeState.preview) return;
  if (!pendingTradeConfirmation) {
    pendingTradeConfirmation = {
      previewId: tradeState.preview.previewId,
      confirmationToken: tradeState.preview.confirmationToken,
      idempotencyKey: newTradeIdempotencyKey(),
    };
  }
  await sendTradeConfirmation();
}

async function sendTradeConfirmation() {
  if (!pendingTradeConfirmation || !tradeCapabilityToken) return;
  tradeState = {
    ...tradeState,
    status: 'SUBMISSION_UNKNOWN',
    message: 'SENDING ONE CONFIRMED TESTNET ORDER · WAIT',
  };
  await renderCurrentScreen();
  try {
    const result = await request('/api/v1/trade-previews/' + pendingTradeConfirmation.previewId + '/confirm', {
      method: 'POST',
      headers: tradeHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        confirmationToken: pendingTradeConfirmation.confirmationToken,
        idempotencyKey: pendingTradeConfirmation.idempotencyKey,
      }),
    });
    pendingTradeConfirmation = null;
    const order = result.order;
    const uncertain = ['SUBMITTING', 'SUBMISSION_UNKNOWN', 'CANCEL_UNKNOWN'].includes(order?.status);
    tradeState = {
      status: uncertain ? 'SUBMISSION_UNKNOWN' : 'ORDER_RESULT',
      order,
      message: uncertain
        ? 'PROVIDER STATE UNKNOWN · TAP TO RECONCILE'
        : order.providerOrderId ? 'BINANCE TESTNET RECEIPT · ' + order.status : 'ORDER ' + order.status,
    };
    await renderCurrentScreen();
    if (order?.providerOrderId) void refreshContext({ manual: true });
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      tradeCapabilityToken = null;
      pendingTradeConfirmation = null;
      tradeState = { status: 'NEEDS_ACCESS', message: 'TRADE ACCESS REVOKED · REAUTHORIZE ON PHONE' };
    } else if (error.status === 409 && ['TRADE_PREVIEW_INVALIDATED', 'TRADE_PREVIEW_EXPIRED',
      'TRADE_PREVIEW_ALREADY_USED'].includes(error.message)) {
      pendingTradeConfirmation = null;
      tradeState = { status: 'INVALIDATED', message: 'PREVIEW CHANGED OR EXPIRED' };
    } else {
      tradeState = {
        ...tradeState,
        status: 'SUBMISSION_UNKNOWN',
        message: 'NO CONFIRMED RESPONSE · TAP TO RECONCILE USING THE SAME IDEMPOTENCY KEY',
      };
    }
    await renderCurrentScreen();
  }
}

async function reconcileTradeOrder() {
  if (pendingTradeConfirmation) {
    await sendTradeConfirmation();
    return;
  }
  const orderId = tradeState.order?.orderId;
  if (!tradeCapabilityToken || !orderId) {
    await refreshTradeState();
    return;
  }
  try {
    const result = await request('/api/v1/orders/' + orderId, { headers: tradeHeaders() });
    const order = result.order;
    const uncertain = ['SUBMITTING', 'SUBMISSION_UNKNOWN', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN'].includes(order.status);
    tradeState = {
      status: uncertain ? 'SUBMISSION_UNKNOWN' : 'ORDER_RESULT',
      order,
      message: uncertain ? 'PROVIDER HAS NOT CONFIRMED FINAL STATE' : 'PROVIDER ORDER STATUS · ' + order.status,
    };
  } catch (error) {
    tradeState = { ...tradeState, status: 'SUBMISSION_UNKNOWN', message: 'RECONCILIATION UNAVAILABLE · NO RESUBMISSION' };
  }
  await renderCurrentScreen();
  if (tradeState.order?.providerOrderId && tradeState.status === 'ORDER_RESULT') {
    void refreshContext({ manual: true });
  }
}

async function cancelTradeOrder() {
  const orderId = tradeState.order?.orderId;
  if (!tradeCapabilityToken || !orderId) return;
  tradeState = { ...tradeState, status: 'CANCELING', message: 'REQUESTING BINANCE TESTNET CANCELLATION' };
  await renderCurrentScreen();
  try {
    const result = await request('/api/v1/orders/' + orderId + '/cancel', {
      method: 'POST',
      headers: tradeHeaders(),
    });
    const order = result.order;
    const uncertain = ['CANCEL_REQUESTED', 'CANCEL_UNKNOWN'].includes(order.status);
    tradeState = {
      status: uncertain ? 'SUBMISSION_UNKNOWN' : 'ORDER_RESULT',
      order,
      message: uncertain ? 'CANCEL NOT YET CONFIRMED · TAP TO RECONCILE' : 'PROVIDER ORDER STATUS · ' + order.status,
    };
  } catch (error) {
    tradeState = { ...tradeState, status: 'SUBMISSION_UNKNOWN', message: 'CANCEL STATUS UNKNOWN · RECONCILE WITH BINANCE' };
  }
  await renderCurrentScreen();
  if (tradeState.order?.providerOrderId && tradeState.status === 'ORDER_RESULT') {
    void refreshContext({ manual: true });
  }
}

async function handleTradeCapture(action) {
  if (activeScreen !== 'TRADE') return;
  if (action === 'REQUEST_ACCESS') await startTradeCapabilityChallenge();
  else if (action === 'CONFIRM_ORDER') await confirmTradePreview();
  else if (action === 'CANCEL_ORDER') await cancelTradeOrder();
  else if (action === 'RECONCILE') await reconcileTradeOrder();
}

async function verifySession(token) {
  const result = await request('/api/v1/session', {
    headers: { Authorization: 'Bearer ' + token },
  });
  const scopes = result.session?.scopes;
  if (!Array.isArray(scopes) || scopes.length !== 1 || scopes[0] !== 'session:read') {
    throw new Error('SESSION_SCOPE_INVALID');
  }
  if (result.account?.provider !== 'BINANCE' ||
      result.account?.environment !== 'SPOT_TESTNET' ||
      result.account?.status !== 'ACTIVE' ||
      typeof result.account?.maskedApiKey !== 'string' ||
      result.g2ClientReceivesApiSecret !== false ||
      typeof result.session?.selectedSymbol !== 'string' ||
      !/^[A-Z0-9]{3,20}$/.test(result.session.selectedSymbol)) {
    throw new Error('SESSION_ACCOUNT_INVALID');
  }
  return result;
}

function isSessionInvalid(error) {
  return error?.status === 401 || error?.status === 403 ||
    ['SESSION_SCOPE_INVALID', 'SESSION_ACCOUNT_INVALID', 'SESSION_INVALID_OR_EXPIRED',
      'SESSION_SCOPE_REQUIRED', 'SESSION_CONNECTION_UNAVAILABLE'].includes(error?.message);
}

function stopContextPolling() {
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = null;
}

function stopPairingPolling() {
  if (pairingTimer !== null) clearTimeout(pairingTimer);
  pairingTimer = null;
}

function scheduleContextPoll(delayMs = pollDelayMs) {
  stopContextPolling();
  if (!sessionToken || !isForeground) return;
  pollTimer = setTimeout(() => { void refreshContext(); }, Math.max(0, delayMs));
}

function schedulePairingPoll(callback, delayMs) {
  stopPairingPolling();
  if (!isForeground) return;
  pairingTimer = setTimeout(callback, delayMs);
}

async function repairInvalidSession(reason = 'SESSION INVALID OR REVOKED') {
  if (sessionRepairInFlight) return;
  sessionRepairInFlight = true;
  stopContextPolling();
  localStorage.removeItem(SESSION_KEY);
  sessionToken = null;
  sessionInfo = null;
  tradeCapabilityToken = null;
  tradeCapabilityChallenge = null;
  pendingTradeConfirmation = null;
  stopTradeCapabilityPolling();
  tradeState = { status: 'NEEDS_ACCESS', message: 'SESSION REPAIR REQUIRED' };
  context = null;
  contextReceivedAt = 0;
  signalState = { status: 'OFFLINE', items: [], receivedAt: 0 };
  viewState.signalOffset = 0;
  previousObservation = null;
  alertStates = new Map();
  alertBanner = null;
  try {
    await showStatus(reason + '\n\nSTARTING SAFE REPAIR...');
    await refreshPairing();
  } finally {
    sessionRepairInFlight = false;
  }
}

function updateAlertState(nextContext) {
  if (currentSymbol !== nextContext.symbol) {
    previousObservation = null;
    alertStates = new Map();
    alertBanner = null;
    alertBannerExpiresAt = 0;
    currentSymbol = nextContext.symbol;
  }

  const ticker = nextContext.market?.components?.ticker;
  const evaluated = evaluateForegroundAlerts({
    symbol: nextContext.symbol,
    price: nextContext.market?.lastPrice,
    quoteAsOf: ticker?.asOf,
    quoteStatus: ticker?.status,
    quoteAgeMs: ticker?.ageMs,
    rules: nextContext.alerts?.rules,
    previousObservation,
    previousStates: alertStates,
    fixture: nextContext.fixture === true,
  });
  previousObservation = evaluated.previousObservation;
  alertStates = evaluated.states;

  if (evaluated.triggeredAlertIds.length > 0) {
    const rule = (nextContext.alerts?.rules || []).find((item) =>
      item.alertId === evaluated.triggeredAlertIds[0]);
    if (rule) {
      alertBanner = 'ALERT ' + rule.symbol + ' ' + rule.direction + ' ' + rule.targetPrice;
      alertBannerExpiresAt = Date.now() + 12000;
    }
  }
}

async function refreshSignals() {
  if (!sessionToken) return;
  try {
    const result = await request('/api/v1/session/signals', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    signalState = {
      status: 'ONLINE',
      items: Array.isArray(result.signals) ? result.signals : [],
      receivedAt: Date.now(),
    };
    viewState.signalOffset = Math.min(viewState.signalOffset || 0, Math.max(0, signalState.items.length - 1));
  } catch (error) {
    if (isSessionInvalid(error)) throw error;
    signalState = {
      ...signalState,
      status: signalState.items.length ? 'STALE' : 'OFFLINE',
    };
    console.warn('[G2] Telegram signal refresh unavailable:', error.message);
  }
}
async function refreshContext({ manual = false } = {}) {
  if (!sessionToken || !isForeground) return;
  if (pollInFlight) {
    if (manual) pollRequested = true;
    return;
  }
  pollInFlight = true;
  try {
    if (!sessionInfo || Date.now() - lastSessionCheckAt > 60_000) {
      try {
        sessionInfo = await verifySession(sessionToken);
        lastSessionCheckAt = Date.now();
      } catch (error) {
        if (isSessionInvalid(error)) {
          await repairInvalidSession();
          return;
        }
        console.warn('[G2] session revalidation unavailable; preserving the session:', error.message);
      }
    }

    const result = await request('/api/v1/session/context', {
      headers: { Authorization: 'Bearer ' + sessionToken },
    });
    context = result;
    contextReceivedAt = Date.now();
    updateAlertState(result);
    await refreshSignals();
    pollDelayMs = POLL_INTERVAL_MS;
    await renderCurrentScreen();
  } catch (error) {
    if (isSessionInvalid(error)) {
      await repairInvalidSession();
      return;
    }
    console.warn('[G2] context refresh unavailable:', error.message);
    pollDelayMs = error.status === 429
      ? Math.min(MAX_BACKOFF_MS, Math.max(15000, pollDelayMs * 2))
      : Math.min(MAX_BACKOFF_MS, Math.max(POLL_INTERVAL_MS, pollDelayMs * 2));
    if (context) {
      await renderCurrentScreen();
    } else {
      await showStatus(error.status === 429
        ? 'API RATE LIMITED\n\nWAITING BEFORE RETRY'
        : 'SESSION CONTEXT UNAVAILABLE\n\nCHECK NETWORK\nTAP TO RETRY');
    }
  } finally {
    pollInFlight = false;
    const refreshAgain = pollRequested;
    pollRequested = false;
    scheduleContextPoll(refreshAgain ? 0 : pollDelayMs);
  }
}

async function activateSession(token, verified = null) {
  stopTradeCapabilityPolling();
  tradeCapabilityToken = null;
  tradeCapabilityChallenge = null;
  pendingTradeConfirmation = null;
  tradeState = { status: 'NEEDS_ACCESS', message: 'SEPARATE G2 TRADE ACCESS IS DISABLED' };
  sessionToken = token;
  sessionInfo = verified;
  lastSessionCheckAt = verified ? Date.now() : 0;
  activeScreen = 'SESSION';
  viewState.depthOffset = 0;
  viewState.accountOffset = 0;
  viewState.activityOffset = 0;
  viewState.alertOffset = 0;
  viewState.signalOffset = 0;
  signalState = { status: 'OFFLINE', items: [], receivedAt: 0 };
  await refreshContext({ manual: true });
}

async function restoreExistingSession() {
  const token = localStorage.getItem(SESSION_KEY);
  if (!token) return false;
  sessionToken = token;
  try {
    sessionInfo = await verifySession(token);
    lastSessionCheckAt = Date.now();
    return true;
  } catch (error) {
    if (isSessionInvalid(error)) {
      localStorage.removeItem(SESSION_KEY);
      sessionToken = null;
      sessionInfo = null;
      return false;
    }
    console.warn('[G2] stored session check unavailable; preserving it:', error.message);
    return true;
  }
}

async function refreshPairing() {
  if (pairingRequestInFlight || sessionToken || !isForeground) return;
  pairingRequestInFlight = true;
  const generation = ++pairingGeneration;
  try {
    await startPairing(generation);
  } catch (error) {
    await showStatus('BACKEND UNAVAILABLE\n\nCHECK CONNECTION\nTAP TO RETRY PAIRING');
    console.warn('[G2] pairing startup failed:', error.message);
  } finally {
    pairingRequestInFlight = false;
  }
}

async function startPairing(generation) {
  await showStatus('ESVANE\nPAIRING SESSION\n\nCONTACTING SECURE BACKEND...');
  let challenge = null;
  try {
    const candidate = JSON.parse(sessionStorage.getItem(PAIRING_KEY) || 'null');
    if (candidate && /^\d{8}$/.test(candidate.pairingCode) &&
        typeof candidate.pollToken === 'string' &&
        Date.parse(candidate.expiresAt) > Date.now() + 2500) {
      challenge = candidate;
    }
  } catch { /* Invalid pairing cache is safely ignored. */ }

  if (!challenge) {
    sessionStorage.removeItem(PAIRING_KEY);
    challenge = await request('/api/v1/pairing/challenges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceLabel: 'Even Realities G2' }),
    });
    sessionStorage.setItem(PAIRING_KEY, JSON.stringify(challenge));
  }

  await showStatus(
    'PAIR THIS G2\n\nCODE  ' + challenge.pairingCode +
    '\n\nOPEN PHONE SETUP\nENTER THE 8 DIGITS\nEXPIRES IN 5 MIN',
  );

  let finished = false;
  let busy = false;
  const poll = async () => {
    if (finished || busy || generation !== pairingGeneration || !isForeground) return;
    busy = true;
    try {
      const result = await request('/api/v1/pairing/challenges/' + challenge.challengeId, {
        headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
      });

      if (result.status === 'PAIRED' && result.sessionToken) {
        localStorage.setItem(SESSION_KEY, result.sessionToken);
        let verified;
        try {
          verified = await verifySession(result.sessionToken);
        } catch (error) {
          if (isSessionInvalid(error)) {
            localStorage.removeItem(SESSION_KEY);
            sessionStorage.removeItem(PAIRING_KEY);
            finished = true;
            await showStatus('SESSION NOT VERIFIED\n\nTAP TO REQUEST A NEW PAIRING');
            return;
          }
          await showStatus('SESSION CHECK UNAVAILABLE\n\nRETRYING VERIFICATION...');
          return;
        }
        await request('/api/v1/pairing/challenges/' + challenge.challengeId + '/ack', {
          method: 'POST',
          headers: { 'X-Pairing-Poll-Token': challenge.pollToken },
        });
        sessionStorage.removeItem(PAIRING_KEY);
        finished = true;
        await activateSession(result.sessionToken, verified);
        return;
      }

      if (result.status === 'EXPIRED') {
        sessionStorage.removeItem(PAIRING_KEY);
        finished = true;
        await showStatus('PAIRING EXPIRED\n\nTAP TO GET NEW CODE');
        return;
      }
    } catch (error) {
      if (error.status === 401 || error.status === 404) {
        sessionStorage.removeItem(PAIRING_KEY);
        finished = true;
        await showStatus('PAIRING CHALLENGE INVALID\n\nREQUESTING A FRESH CODE...');
        void refreshPairing();
        return;
      }
      await showStatus('BACKEND CONNECTION LOST\n\nCHECK NETWORK\nPAIRING IS NOT COMPLETE');
      console.warn('[G2] pairing poll failed:', error.message);
    } finally {
      busy = false;
    }
    if (!finished && isForeground) schedulePairingPoll(poll, 2000);
  };

  schedulePairingPoll(poll, 1500);
}

async function validateBeforeNavigation() {
  if (!sessionToken) {
    await refreshPairing();
    return false;
  }
  try {
    sessionInfo = await verifySession(sessionToken);
    lastSessionCheckAt = Date.now();
    return true;
  } catch (error) {
    if (isSessionInvalid(error)) {
      await repairInvalidSession();
    } else {
      await showStatus('SESSION CHECK UNAVAILABLE\n\nKEEPING SESSION SAFE\nTAP TO RETRY');
    }
    return false;
  }
}

function maxScrollOffset() {
  if (!context) return 0;
  if (activeScreen === 'MARKET') {
    const rows = Math.max((context.market?.depth?.asks || []).length, (context.market?.depth?.bids || []).length);
    return Math.max(0, rows - 3);
  }
  if (activeScreen === 'ACCOUNT') {
    const balances = Array.isArray(context.account?.balances) ? context.account.balances : [];
    const otherBalances = balances.filter((balance) =>
      balance.asset !== context.baseAsset && balance.asset !== context.quoteAsset);
    return Math.max(0, otherBalances.length - 3);
  }
  if (activeScreen === 'ACTIVITY') {
    const orders = Array.isArray(context.activity?.openOrders) ? context.activity.openOrders.length : 0;
    const fills = Array.isArray(context.activity?.recentFills) ? context.activity.recentFills.length : 0;
    return Math.max(0, orders + fills - 5);
  }
  if (activeScreen === 'ALERTS') return Math.max(0, (context.alerts?.rules || []).length - 5);
  if (activeScreen === 'SIGNAL_DETAIL') return Math.max(0, (signalState.items || []).length - 1);
  return 0;
}

function scrollKey() {
  return ({
    MARKET: 'depthOffset',
    ACCOUNT: 'accountOffset',
    ACTIVITY: 'activityOffset',
    ALERTS: 'alertOffset',
    SIGNAL_DETAIL: 'signalOffset',
  })[activeScreen] || null;
}

async function navigateTo(screen) {
  if (!SCREEN_ORDER.includes(screen) || !context) return;
  if (!await validateBeforeNavigation()) return;
  activeScreen = screen;
  viewState.depthOffset = 0;
  viewState.accountOffset = 0;
  viewState.activityOffset = 0;
  viewState.alertOffset = 0;
  if (screen === 'SIGNAL_DETAIL') viewState.signalOffset = 0;
  await renderCurrentScreen();
  if (screen === 'TRADE') {
    if (tradeCapabilityToken) await refreshTradeState();
    else if (tradeCapabilityChallenge) {
      tradeState = { status: 'WAITING_APPROVAL', code: tradeCapabilityChallenge.pairingCode, message: 'ENTER THIS CODE IN THE PHONE COMPANION' };
      await renderCurrentScreen();
      scheduleTradeCapabilityPoll(500);
    } else {
      tradeState = { status: 'NEEDS_ACCESS', message: 'SEPARATE G2 TRADE ACCESS IS DISABLED' };
      await renderCurrentScreen();
    }
  }
}

async function navigateNext() {
  if (!context) {
    if (sessionToken) await refreshContext({ manual: true });
    else await refreshPairing();
    return;
  }
  const index = SCREEN_ORDER.indexOf(activeScreen);
  await navigateTo(SCREEN_ORDER[(index + 1) % SCREEN_ORDER.length]);
}

async function handleScroll(eventType) {
  const key = scrollKey();
  if (!key) return;
  const max = maxScrollOffset();
  viewState[key] = Math.max(0, Math.min(max, viewState[key] + (eventType === OsEventTypeList.SCROLL_BOTTOM_EVENT ? 1 : -1)));
  await renderCurrentScreen();
}

async function handleForegroundExit() {
  isForeground = false;
  stopContextPolling();
  stopPairingPolling();
  stopTradeCapabilityPolling();
  previousObservation = null;
}

async function handleForegroundEnter() {
  if (isForeground) return;
  isForeground = true;
  previousObservation = null;
  if (tradeCapabilityChallenge) scheduleTradeCapabilityPoll(500);
  if (sessionToken) {
    try {
      sessionInfo = await verifySession(sessionToken);
      lastSessionCheckAt = Date.now();
      await refreshContext({ manual: true });
      if (activeScreen === 'TRADE' && tradeCapabilityToken) await refreshTradeState();
    } catch (error) {
      if (isSessionInvalid(error)) await repairInvalidSession();
      else {
        await showStatus('SESSION CHECK UNAVAILABLE\n\nKEEPING SESSION SAFE\nTAP TO RETRY');
        scheduleContextPoll(5000);
      }
    }
  } else {
    await refreshPairing();
  }
}

bridge.onEvenHubEvent(async (event) => {
  const decision = resolveEvenHubEvent(event, {
    activeScreen,
    isForeground,
    menuOverlayOpen,
    tradeState,
    lastNavigationInputAt,
    now: Date.now(),
  });

  if (decision.menuOverlayOpen !== undefined) {
    menuOverlayOpen = decision.menuOverlayOpen;
  }

  switch (decision.action) {
    case 'FOREGROUND_EXIT':
    case 'ABNORMAL_EXIT':
      await handleForegroundExit();
      return;
    case 'FOREGROUND_ENTER':
      await handleForegroundEnter();
      return;
    case 'MENU_ITEM': {
      const screen = SCREEN_ORDER[decision.itemID - 1];
      if (screen) await navigateTo(screen);
      return;
    }
    case 'SHUTDOWN':
      await bridge.shutDownPageContainer(1);
      return;
    case 'SCROLL':
      await handleScroll(decision.eventType);
      return;
    case 'TRADE_CAPTURE':
      lastNavigationInputAt = Date.now();
      await handleTradeCapture(decision.tradeAction);
      return;
    case 'NAVIGATE_NEXT':
      lastNavigationInputAt = Date.now();
      await navigateNext();
      return;
    default:
      return;
  }
});

// The native Even Hub FOREGROUND_EXIT / FOREGROUND_ENTER events are authoritative.
// WebView2 may report document.hidden during simulator startup even while the glasses app is active.
window.addEventListener('pagehide', () => { void handleForegroundExit(); });

const hasSession = await restoreExistingSession();
if (hasSession) {
  await activateSession(sessionToken, sessionInfo);
} else {
  await refreshPairing();
}
document.querySelector('#app').textContent = 'Esvane G2 session bridge ready.';
