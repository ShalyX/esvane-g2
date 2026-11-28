import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BinanceGatewayError } from './binance.js';
import { SessionContextService } from './session-context.js';
import { constantTimeHexEqual, sha256 } from './crypto.js';
import { Auth0AuthenticationError } from './auth0.js';
import { TradeExecutionStore } from './trade-store.js';
import { TradeExecutionService } from './trade-service.js';
import { TelegramStore } from './telegram-store.js';
import { TelegramService } from './telegram-service.js';
import { handleTelegramRoutes } from './telegram-routes.js';

const companionRoot = fileURLToPath(new URL('../../companion/', import.meta.url));

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

class RateLimiter {
  constructor({ clock = () => Date.now() } = {}) {
    this.clock = clock;
    this.entries = new Map();
  }

  allow(key, limit, windowMs) {
    const now = this.clock();
    const current = this.entries.get(key);
    if (!current || current.resetAt <= now) {
      this.entries.set(key, { count: 1, resetAt: now + windowMs });
      if (this.entries.size > 2000) {
        for (const [entryKey, entry] of this.entries) {
          if (entry.resetAt <= now) this.entries.delete(entryKey);
        }
      }
      return true;
    }
    if (current.count >= limit) return false;
    current.count += 1;
    return true;
  }
}

function isLoopback(address = '') {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function isSecureRequest(req, config) {
  if (config.nodeEnv === 'production') {
    return Boolean(req.socket.encrypted) ||
      (config.trustProxy && isLoopback(req.socket.remoteAddress) && req.headers['x-forwarded-proto'] === 'https');
  }
  return isLoopback(req.socket.remoteAddress);
}

function requestOrigin(req, config) {
  const forwarded = config.trustProxy && isLoopback(req.socket.remoteAddress)
    ? req.headers['x-forwarded-proto'] : null;
  const protocol = req.socket.encrypted || forwarded === 'https' ? 'https' : 'http';
  return protocol + '://' + req.headers.host;
}

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Pragma', 'no-cache');
}

function applyCors(req, res, config) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const explicitlyAllowed = config.allowedOrigins.has(origin) ||
    (typeof config.publicOrigin === 'string' && origin === config.publicOrigin);
  const localSameOrigin = config.nodeEnv !== 'production' &&
    isLoopback(req.socket.remoteAddress) &&
    origin === requestOrigin(req, config);
  if (!explicitlyAllowed && !localSameOrigin) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Pairing-Poll-Token, X-Setup-Access-Key');
  res.setHeader('Access-Control-Max-Age', '300');
  return true;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
  });
  res.end(body);
}

async function readJson(req, limitBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw new HttpError(413, 'REQUEST_TOO_LARGE');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'INVALID_JSON');
  }
}

function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  return header.slice(7);
}

const COMPANION_REFRESH_COOKIE = 'esvane_companion_refresh';

function cookieValue(req, name) {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); }
    catch { return null; }
  }
  return null;
}

function companionCookie(token, expiresAt, clock) {
  const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - clock()) / 1000));
  return COMPANION_REFRESH_COOKIE + '=' + encodeURIComponent(token) +
    '; Path=/api/v1/companion/session; HttpOnly; Secure; SameSite=Strict; Max-Age=' + maxAge;
}

function clearCompanionCookie() {
  return COMPANION_REFRESH_COOKIE + '=; Path=/api/v1/companion/session; HttpOnly; Secure; SameSite=Strict; Max-Age=0';
}

function isAllowedCompanionOrigin(req, config) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return false;
  if (config.allowedOrigins.has(origin) || origin === config.publicOrigin) return true;
  return config.nodeEnv !== 'production' && isLoopback(req.socket.remoteAddress) && origin === requestOrigin(req, config);
}

function requireCompanionOrigin(req, config) {
  if (!isAllowedCompanionOrigin(req, config)) throw new HttpError(403, 'COMPANION_ORIGIN_REQUIRED');
}

function validAlertPrice(value) {
  if (typeof value !== 'string' || value.length > 40) return false;
  const match = value.match(/^(?:0|[1-9]\d*)(?:\.(\d+))?$/);
  if (!match || (match[1] && match[1].length > 18)) return false;
  return /[1-9]/.test(value.replace('.', ''));
}

function remoteKey(req) {
  return req.socket.remoteAddress || 'unknown';
}

function requireTradeCapability(req, tradeStore, scope) {
  const capability = tradeStore.getTradeCapability(bearerToken(req));
  if (!capability) throw new HttpError(401, 'TRADE_CAPABILITY_INVALID');
  if (!capability.scopes.includes(scope)) throw new HttpError(403, 'TRADE_SCOPE_REQUIRED');
  return capability;
}

function requireCompanionSession(req, store, scope = 'companion:settings:read') {
  const session = store.getCompanionSession(bearerToken(req));
  if (!session) throw new HttpError(401, 'COMPANION_SESSION_INVALID');
  if (!session.scopes.includes(scope)) throw new HttpError(403, 'COMPANION_SCOPE_REQUIRED');
  return session;
}

async function authenticateOwner(req, store, authenticator) {
  if (!authenticator) throw new Auth0AuthenticationError('AUTH0_NOT_CONFIGURED', 503);
  const identity = await authenticator.authenticateAuthorizationHeader(req.headers.authorization);
  const owner = store.resolveOrCreateUserIdentity(identity);
  if (!owner) throw new Auth0AuthenticationError('AUTH0_USER_UNAVAILABLE', 403);
  return owner;
}

function authorizeSetupAccess(req, config) {
  if (!config.setupAccessKey) return config.nodeEnv !== 'production';
  const supplied = req.headers['x-setup-access-key'];
  if (typeof supplied !== 'string' || supplied.length < 40) return false;
  return constantTimeHexEqual(sha256(supplied), sha256(config.setupAccessKey));
}

async function serveCompanion(pathname, res, config) {
  const files = {
    '/setup': ['setup.html', 'index.html', 'text/html; charset=utf-8'],
    '/setup/': ['setup.html', 'index.html', 'text/html; charset=utf-8'],
    '/setup.js': ['setup.js', 'setup.js', 'text/javascript; charset=utf-8'],
    '/setup.css': ['setup.css', 'setup.css', 'text/css; charset=utf-8'],
    '/app-shell.js': ['app-shell.js', 'app-shell.js', 'text/javascript; charset=utf-8'],
    '/assets/g2-product.png': ['assets/g2-product.png', 'assets/g2-product.png', 'image/png'],
    '/assets/favicon.svg': ['assets/favicon.svg', 'assets/favicon.svg', 'image/svg+xml'],
  };
  const entry = files[pathname];
  if (!entry) return false;
  const [distFile, sourceFile, contentType] = entry;
  let file;
  try {
    file = await fs.readFile(path.join(companionRoot, 'dist', distFile));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (distFile === 'setup.js') throw new HttpError(503, 'COMPANION_BUILD_REQUIRED');
    file = await fs.readFile(path.join(companionRoot, sourceFile));
  }
  res.setHeader('Content-Type', contentType);
  const authOrigin = config.auth0IssuerBaseUrl ? new URL(config.auth0IssuerBaseUrl).origin : null;
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self'",
    "connect-src 'self'" + (authOrigin ? ' ' + authOrigin : ''),
    'frame-src ' + (authOrigin || "'none'"), "worker-src 'self' blob:",
    "img-src 'self' data:", "media-src 'self' data:", "object-src 'none'", "base-uri 'none'",
    "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '));
  res.writeHead(200, { 'Content-Length': file.length });
  res.end(file);
  return true;
}

export function createApiServer({ config, store, binance, authenticator = null, tradeStore = null, tradeService = null, telegramStore = null, telegramService = null, clock = () => Date.now() }) {
  const limiter = new RateLimiter({ clock });
  const sessionContext = new SessionContextService({ binance, store, clock });
  const executionStore = tradeStore || new TradeExecutionStore({
    db: store.db, vault: store.vault, pairingPepper: store.pairingPepper, clock,
  });
  const executionService = tradeService || new TradeExecutionService({
    store, tradeStore: executionStore, binance, clock,
  });
  const telegramDataStore = telegramStore || new TelegramStore({ db: store.db, vault: store.vault, clock });
  const telegramApp = telegramService || new TelegramService({ config, telegramStore: telegramDataStore, clock });

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res);
    if (!applyCors(req, res, config)) {
      sendJson(res, 403, { ok: false, error: 'ORIGIN_NOT_ALLOWED' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, { ok: true, service: 'spot-guard-api', environment: 'SPOT_TESTNET' });
        return;
      }

      if (pathname.startsWith('/api/') && !isSecureRequest(req, config)) {
        throw new HttpError(400, 'HTTPS_REQUIRED');
      }

      if (req.method === 'GET' && ['/setup','/setup/','/setup.js','/setup.css'].includes(pathname) &&
          config.nodeEnv === 'production' && !isSecureRequest(req, config)) {
        throw new HttpError(400, 'HTTPS_REQUIRED');
      }
      if (req.method === 'GET' && await serveCompanion(pathname, res, config)) return;
      if (await handleTelegramRoutes({
        req, res, pathname, config, telegram: telegramApp, telegramStore: telegramDataStore,
        store, limiter, readJson, sendJson, HttpError, bearerToken,
        requireCompanionSession, requireCompanionOrigin,
      })) return;

      if (req.method === 'GET' && pathname === '/api/v1/me') {
        if (!config.auth0Enabled) throw new Auth0AuthenticationError('AUTH0_NOT_CONFIGURED', 503);
        const owner = await authenticateOwner(req, store, authenticator);
        const connectionState = store.getIdentityConnectionState(owner.userId);
        sendJson(res, 200, {
          ok: true,
          userId: owner.userId,
          identityProvider: 'auth0',
          identitySubject: owner.providerSubject,
          ...connectionState,
          legacyConnectionClaimAllowed: Boolean(config.legacyOwnerClaimSubject &&
            config.legacyOwnerClaimSubject === owner.providerSubject),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/connections/binance/testnet/claim-legacy') {
        const owner = await authenticateOwner(req, store, authenticator);
        if (!config.legacyOwnerClaimSubject || config.legacyOwnerClaimSubject !== owner.providerSubject) {
          throw new HttpError(403, 'LEGACY_CONNECTION_CLAIM_NOT_AUTHORIZED');
        }
        const result = store.claimLegacyConnection(owner.userId, {
          setupTokenTtlSeconds: config.setupTokenTtlSeconds,
        });
        if (!result.ok) throw new HttpError(409, result.reason);
        sendJson(res, 200, {
          ok: true,
          status: 'CLAIMED',
          connection: result.connection,
          claimedAt: result.claimedAt,
          setupToken: result.setupToken,
          setupTokenExpiresAt: result.setupTokenExpiresAt,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/connections/binance/testnet') {
        const owner = config.auth0Enabled ? await authenticateOwner(req, store, authenticator) : null;
        if (!owner && !authorizeSetupAccess(req, config)) throw new HttpError(401, 'SETUP_ACCESS_DENIED');
        if (owner && store.getIdentityConnectionState(owner.userId).unclaimedActiveConnectionCount > 0) {
          throw new HttpError(409, 'LEGACY_CONNECTION_CLAIM_REQUIRED');
        }
        if (!limiter.allow('connect:' + remoteKey(req), 4, 15 * 60 * 1000)) {
          throw new HttpError(429, 'CONNECT_RATE_LIMITED');
        }

        const body = await readJson(req, config.requestBodyLimitBytes);
        if (typeof body.apiKey !== 'string' || body.apiKey.length < 16 || body.apiKey.length > 256 ||
            typeof body.apiSecret !== 'string' || body.apiSecret.length < 16 || body.apiSecret.length > 256 ||
            /\s/.test(body.apiKey) || /\s/.test(body.apiSecret)) {
          throw new HttpError(400, 'BINANCE_TESTNET_CREDENTIALS_REQUIRED');
        }
        if (body.acknowledgeNonExecutingTradeCheck !== true) {
          throw new HttpError(400, 'NON_EXECUTING_TRADE_CHECK_ACK_REQUIRED');
        }

        const apiKey = Buffer.from(body.apiKey, 'utf8');
        const apiSecret = Buffer.from(body.apiSecret, 'utf8');
        body.apiKey = '';
        body.apiSecret = '';
        try {
          const account = await binance.verifyConnection(apiKey, apiSecret);
          const connection = owner
            ? store.createOwnedConnection({
              ownerUserId: owner.userId,
              apiKey,
              apiSecret,
              account,
              setupTokenTtlSeconds: config.setupTokenTtlSeconds,
            })
            : store.createConnection({
              apiKey,
              apiSecret,
              account,
              setupTokenTtlSeconds: config.setupTokenTtlSeconds,
            });
          sendJson(res, 201, {
            ok: true,
            provider: 'BINANCE',
            environment: 'SPOT_TESTNET',
            connectionId: connection.connectionId,
            maskedApiKey: connection.maskedApiKey,
            account: connection.account,
            setupToken: connection.setupToken,
            setupTokenExpiresAt: connection.setupTokenExpiresAt,
            tradePermissionVerified: true,
            nonExecutingTradeCheckPerformed: true,
            exchangeOrderPlaced: false,
            g2ClientReceivesApiSecret: false,
            withdrawalAccessRequested: false,
          });
        } finally {
          apiKey.fill(0);
          apiSecret.fill(0);
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/companion/session') {
        requireCompanionOrigin(req, config);
        const created = store.createCompanionSession(bearerToken(req));
        if (!created) throw new HttpError(401, 'SETUP_SESSION_INVALID');
        res.setHeader('Set-Cookie', companionCookie(created.refreshToken, created.refreshExpiresAt, clock));
        sendJson(res, 201, {
          ok: true,
          sessionId: created.sessionId,
          accessToken: created.accessToken,
          accessExpiresAt: created.accessExpiresAt,
          scopes: created.scopes,
          refreshTokenInHttpOnlyCookie: true,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/companion/session/refresh') {
        requireCompanionOrigin(req, config);
        const refreshToken = cookieValue(req, COMPANION_REFRESH_COOKIE);
        const rotated = store.rotateCompanionSession(refreshToken);
        if (!rotated || !rotated.ok) {
          res.setHeader('Set-Cookie', clearCompanionCookie());
          throw new HttpError(401, rotated?.reason || 'COMPANION_SESSION_INVALID');
        }
        res.setHeader('Set-Cookie', companionCookie(rotated.refreshToken, rotated.refreshExpiresAt, clock));
        sendJson(res, 200, {
          ok: true,
          sessionId: rotated.sessionId,
          accessToken: rotated.accessToken,
          accessExpiresAt: rotated.accessExpiresAt,
          scopes: rotated.scopes,
          refreshTokenInHttpOnlyCookie: true,
        });
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/v1/companion/session') {
        requireCompanionOrigin(req, config);
        const refreshToken = cookieValue(req, COMPANION_REFRESH_COOKIE);
        const accessToken = bearerToken(req);
        if (refreshToken) store.revokeCompanionSessionByRefreshToken(refreshToken);
        else if (accessToken) store.revokeCompanionSessionByAccessToken(accessToken);
        res.setHeader('Set-Cookie', clearCompanionCookie());
        sendJson(res, 200, { ok: true, status: 'REVOKED' });
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/v1/connections/binance/testnet') {
        const token = bearerToken(req);
        const setup = store.getSetupConnection(token);
        const companion = store.getCompanionSession(token);
        const connectionId = setup?.connectionId || companion?.connectionId;
        if (companion && !setup) requireCompanionOrigin(req, config);
        if (!connectionId || !store.revokeConnectionById(connectionId)) {
          throw new HttpError(401, setup ? 'SETUP_SESSION_INVALID' : 'COMPANION_SESSION_INVALID');
        }
        res.setHeader('Set-Cookie', clearCompanionCookie());
        sendJson(res, 200, { ok: true, status: 'REVOKED', credentialsDeletedFromActiveStore: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/pairing/challenges') {
        if (!limiter.allow('challenge:' + remoteKey(req), 8, 10 * 60 * 1000)) {
          throw new HttpError(429, 'PAIRING_RATE_LIMITED');
        }
        const body = await readJson(req, config.requestBodyLimitBytes);
        const challenge = store.createPairingChallenge({
          deviceLabel: typeof body.deviceLabel === 'string' ? body.deviceLabel : 'Even Realities G2',
          ttlSeconds: config.pairingTtlSeconds,
        });
        sendJson(res, 201, {
          ok: true,
          challengeId: challenge.challengeId,
          pairingCode: challenge.pairingCode,
          pollToken: challenge.pollToken,
          expiresAt: challenge.expiresAt,
        });
        return;
      }

      if (req.method === 'POST' && (pathname === '/api/v1/pairing/approve' ||
          pathname === '/api/v1/companion/pairing/approve')) {
        let companionSession;
        if (pathname === '/api/v1/companion/pairing/approve') {
          requireCompanionOrigin(req, config);
          companionSession = requireCompanionSession(req, store, 'companion:settings:write');
          if (!companionSession.ownerUserId) throw new HttpError(403, 'COMPANION_OWNER_REQUIRED');
        }
        if (!limiter.allow('approve:' + remoteKey(req), 6, 5 * 60 * 1000)) {
          throw new HttpError(429, 'PAIRING_APPROVAL_RATE_LIMITED');
        }
        const body = await readJson(req, config.requestBodyLimitBytes);
        const pairing = { pairingCode: body.pairingCode, sessionTtlSeconds: config.sessionTtlSeconds };
        const result = companionSession
          ? store.approveCompanionPairing({ ...pairing, companionSession, recoverDraft: body.recoverDraft === true })
          : store.approvePairing({ ...pairing, setupToken: bearerToken(req) });
        if (!result.ok) {
          const status = result.reason === 'SETUP_SESSION_INVALID' ? 401 :
            result.reason === 'PAIRING_CODE_EXPIRED' ? 410 : 422;
          throw new HttpError(status, result.reason);
        }
        sendJson(res, 200, { ok: true, status: result.status, deviceLabel: result.deviceLabel });
        return;
      }

      const pairingMatch = pathname.match(/^\/api\/v1\/pairing\/challenges\/([0-9a-f-]{36})$/i);
      if (req.method === 'GET' && pairingMatch) {
        const result = store.pollPairing({
          challengeId: pairingMatch[1],
          pollToken: req.headers['x-pairing-poll-token'],
        });
        if (!result.ok) throw new HttpError(401, result.reason);
        sendJson(res, 200, result);
        return;
      }

      const ackMatch = pathname.match(/^\/api\/v1\/pairing\/challenges\/([0-9a-f-]{36})\/ack$/i);
      if (req.method === 'POST' && ackMatch) {
        const pollToken = req.headers['x-pairing-poll-token'];
        if (!store.acknowledgePairing({ challengeId: ackMatch[1], pollToken })) {
          throw new HttpError(401, 'PAIRING_CHALLENGE_INVALID');
        }
        sendJson(res, 200, { ok: true, status: 'DELIVERED' });
        return;
      }


      if (req.method === 'POST' && pathname === '/api/v1/session/trade-capability/challenges') {
        const session = store.getSession(bearerToken(req));
        if (!session || !session.scopes.includes('session:read')) throw new HttpError(401, 'SESSION_INVALID_OR_EXPIRED');
        if (!limiter.allow('trade-capability-challenge:' + session.sessionId, 3, 5 * 60 * 1000)) {
          throw new HttpError(429, 'TRADE_CAPABILITY_CHALLENGE_RATE_LIMITED');
        }
        const challenge = executionStore.createTradeCapabilityChallenge(session);
        if (!challenge) throw new HttpError(409, 'G2_DEVICE_NOT_REGISTERED');
        sendJson(res, 201, { ok: true, ...challenge });
        return;
      }

      const tradeCapabilityPollMatch = pathname.match(/^\/api\/v1\/session\/trade-capability\/challenges\/([0-9a-f-]{36})$/i);
      if (req.method === 'GET' && tradeCapabilityPollMatch) {
        const result = executionStore.pollTradeCapabilityChallenge({
          challengeId: tradeCapabilityPollMatch[1],
          pollToken: req.headers['x-pairing-poll-token'],
        });
        if (!result.ok) throw new HttpError(401, result.reason);
        sendJson(res, 200, result);
        return;
      }

      const tradeCapabilityAckMatch = pathname.match(/^\/api\/v1\/session\/trade-capability\/challenges\/([0-9a-f-]{36})\/ack$/i);
      if (req.method === 'POST' && tradeCapabilityAckMatch) {
        const pollToken = req.headers['x-pairing-poll-token'];
        if (!executionStore.acknowledgeTradeCapabilityChallenge({
          challengeId: tradeCapabilityAckMatch[1], pollToken,
        })) throw new HttpError(401, 'TRADE_CAPABILITY_CHALLENGE_INVALID');
        sendJson(res, 200, { ok: true, status: 'DELIVERED' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/companion/settings') {
        const session = store.getCompanionSession(bearerToken(req));
        if (!session) throw new HttpError(401, 'COMPANION_SESSION_INVALID');
        if (!session.scopes.includes('companion:settings:read')) throw new HttpError(403, 'COMPANION_SCOPE_REQUIRED');
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        sendJson(res, 200, { ok: true, ...settings });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/companion/session/context') {
        const session = requireCompanionSession(req, store, 'companion:settings:read');
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        const requestedSymbol = url.searchParams.get('symbol');
        const symbol = requestedSymbol === null ? settings.selectedSymbol : requestedSymbol;
        if (typeof symbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(symbol)) {
          throw new HttpError(422, 'BINANCE_SYMBOL_INVALID');
        }
        if (symbol !== settings.selectedSymbol) throw new HttpError(409, 'SYMBOL_NOT_SELECTED');
        const context = await sessionContext.getContext({ session, symbol });
        sendJson(res, 200, { ok: true, selectedSymbol: settings.selectedSymbol, ...context });
        return;
      }

      if (req.method === 'PUT' && pathname === '/api/v1/companion/settings') {
        requireCompanionOrigin(req, config);
        const session = store.getCompanionSession(bearerToken(req));
        if (!session) throw new HttpError(401, 'COMPANION_SESSION_INVALID');
        if (!session.scopes.includes('companion:settings:write')) throw new HttpError(403, 'COMPANION_SCOPE_REQUIRED');
        const body = await readJson(req, config.requestBodyLimitBytes);
        if (typeof body.selectedSymbol !== 'string' || !/^[A-Z0-9]{3,20}$/.test(body.selectedSymbol)) {
          throw new HttpError(400, 'BINANCE_SYMBOL_INVALID');
        }
        await binance.getSymbolInfo(body.selectedSymbol);
        const settings = store.saveSelectedSymbol(session.connectionId, body.selectedSymbol);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        sendJson(res, 200, { ok: true, ...settings });
        return;
      }


      if (req.method === 'GET' && pathname === '/api/v1/companion/devices') {
        const session = requireCompanionSession(req, store);
        sendJson(res, 200, { ok: true, devices: executionStore.listPairedDevices(session) });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/companion/trading-access/approve') {
        requireCompanionOrigin(req, config);
        const session = requireCompanionSession(req, store, 'companion:settings:write');
        if (!limiter.allow('trade-access-approve:' + session.sessionId, 5, 5 * 60 * 1000)) {
          throw new HttpError(429, 'TRADE_ACCESS_APPROVAL_RATE_LIMITED');
        }
        const body = await readJson(req, config.requestBodyLimitBytes);
        const result = executionStore.approveTradeCapability(session, body.pairingCode);
        if (!result.ok) throw new HttpError(result.reason === 'COMPANION_SCOPE_REQUIRED' ? 403 : 409, result.reason);
        sendJson(res, 200, result);
        return;
      }

      const tradeAccessRevokeMatch = pathname.match(/^\/api\/v1\/companion\/devices\/([0-9a-f-]{36})\/trading-access\/revoke$/i);
      if (req.method === 'POST' && tradeAccessRevokeMatch) {
        requireCompanionOrigin(req, config);
        const session = requireCompanionSession(req, store, 'companion:settings:write');
        if (!executionStore.revokeDeviceTradeCapability(session, tradeAccessRevokeMatch[1])) {
          throw new HttpError(404, 'G2_DEVICE_NOT_FOUND');
        }
        sendJson(res, 200, { ok: true, status: 'REVOKED' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/companion/trade-settings') {
        const session = requireCompanionSession(req, store);
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        const symbolInfo = await binance.getSymbolInfo(settings.selectedSymbol);
        const riskLimits = executionStore.getTradeSettings(
          session.ownerUserId, session.connectionId, settings.selectedSymbol,
        );
        sendJson(res, 200, {
          ok: true,
          symbol: settings.selectedSymbol,
          baseAsset: symbolInfo.baseAsset,
          quoteAsset: symbolInfo.quoteAsset,
          configured: Boolean(riskLimits),
          riskLimits,
        });
        return;
      }

      if (req.method === 'PUT' && pathname === '/api/v1/companion/trade-settings') {
        requireCompanionOrigin(req, config);
        const session = requireCompanionSession(req, store, 'companion:settings:write');
        const body = await readJson(req, config.requestBodyLimitBytes);
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        const symbolInfo = await binance.getSymbolInfo(settings.selectedSymbol);
        const saved = executionStore.saveTradeSettings(session.ownerUserId, session.connectionId, {
          symbol: settings.selectedSymbol,
          quoteAsset: symbolInfo.quoteAsset,
          maxSpreadBps: body.maxSpreadBps,
        });
        if (!saved) throw new HttpError(400, 'TRADE_RISK_LIMITS_INVALID');
        sendJson(res, 200, { ok: true, riskLimits: saved });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/companion/trade-intents') {
        requireCompanionOrigin(req, config);
        const session = requireCompanionSession(req, store, 'companion:settings:write');
        if (!limiter.allow('trade-draft:' + session.sessionId, 10, 60 * 1000)) {
          throw new HttpError(429, 'TRADE_DRAFT_RATE_LIMITED');
        }
        const body = await readJson(req, config.requestBodyLimitBytes);
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        const symbol = body.symbol || settings.selectedSymbol;
        if (symbol !== settings.selectedSymbol) throw new HttpError(409, 'SYMBOL_NOT_SELECTED');
        const riskLimits = executionStore.getTradeSettings(session.ownerUserId, session.connectionId, symbol);
        if (!riskLimits) throw new HttpError(409, 'TRADE_RISK_LIMITS_NOT_CONFIGURED');
        const symbolInfo = await binance.getSymbolInfo(symbol);
        if (riskLimits.quoteAsset !== symbolInfo.quoteAsset) throw new HttpError(409, 'TRADE_RISK_LIMITS_MARKET_MISMATCH');
        const sourceSignalId = body.sourceSignalId == null ? null : body.sourceSignalId;
        if (sourceSignalId !== null && (typeof sourceSignalId !== 'string' ||
            !telegramDataStore.getSignalForDraft(session.ownerUserId, sourceSignalId, {
              includeMtproto: telegramApp.mtprotoPolicyBlocked === false,
            }))) {
          throw new HttpError(409, 'TELEGRAM_SIGNAL_NOT_DRAFTABLE');
        }
        const draft = executionStore.createTradeIntent(session, {
          symbol, side: body.side, price: body.price, quantity: body.quantity,
        }, sourceSignalId ? { origin: 'TELEGRAM', sourceSignalId } : { origin: 'MANUAL' });
        if (!draft || draft.ok === false) {
          throw new HttpError(draft?.reason === 'TRADE_INTENT_ALREADY_OPEN' ? 409 : 400,
            draft?.reason || 'ORDER_DRAFT_INVALID');
        }
        sendJson(res, 201, { ok: true, intent: draft });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/v1/companion/alerts') {
        requireCompanionOrigin(req, config);
        const session = store.getCompanionSession(bearerToken(req));
        if (!session) throw new HttpError(401, 'COMPANION_SESSION_INVALID');
        if (!session.scopes.includes('companion:settings:write')) throw new HttpError(403, 'COMPANION_SCOPE_REQUIRED');
        const body = await readJson(req, config.requestBodyLimitBytes);
        if (!['ABOVE', 'BELOW'].includes(body.direction) || !validAlertPrice(body.targetPrice)) {
          throw new HttpError(400, 'PRICE_ALERT_INVALID');
        }
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        if (settings.alerts.length >= 20) throw new HttpError(409, 'PRICE_ALERT_LIMIT_REACHED');
        await binance.getSymbolInfo(settings.selectedSymbol);
        const alert = store.createPriceAlert(session.connectionId, {
          symbol: settings.selectedSymbol,
          direction: body.direction,
          targetPrice: body.targetPrice,
        });
        if (!alert) throw new HttpError(409, 'PRICE_ALERT_CREATE_FAILED');
        sendJson(res, 201, { ok: true, alert });
        return;
      }

      const alertEnabledMatch = pathname.match(/^\/api\/v1\/companion\/alerts\/([0-9a-f-]{36})\/enabled$/i);
      if (req.method === 'POST' && alertEnabledMatch) {
        requireCompanionOrigin(req, config);
        const session = store.getCompanionSession(bearerToken(req));
        if (!session) throw new HttpError(401, 'COMPANION_SESSION_INVALID');
        if (!session.scopes.includes('companion:settings:write')) throw new HttpError(403, 'COMPANION_SCOPE_REQUIRED');
        const body = await readJson(req, config.requestBodyLimitBytes);
        if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'PRICE_ALERT_ENABLED_REQUIRED');
        const alert = store.setPriceAlertEnabled(session.connectionId, alertEnabledMatch[1], body.enabled);
        if (!alert) throw new HttpError(404, 'PRICE_ALERT_NOT_FOUND_OR_NOT_CURRENT_PAIR');
        sendJson(res, 200, { ok: true, alert });
        return;
      }

      const alertMatch = pathname.match(/^\/api\/v1\/companion\/alerts\/([0-9a-f-]{36})$/i);
      if (req.method === 'DELETE' && alertMatch) {
        requireCompanionOrigin(req, config);
        const session = store.getCompanionSession(bearerToken(req));
        if (!session) throw new HttpError(401, 'COMPANION_SESSION_INVALID');
        if (!session.scopes.includes('companion:settings:write')) throw new HttpError(403, 'COMPANION_SCOPE_REQUIRED');
        if (!store.deletePriceAlert(session.connectionId, alertMatch[1])) {
          throw new HttpError(404, 'PRICE_ALERT_NOT_FOUND');
        }
        sendJson(res, 200, { ok: true, status: 'DELETED' });
        return;
      }



      if (req.method === 'GET' && pathname === '/api/v1/companion/trade-intents/current') {
        const session = requireCompanionSession(req, store);
        sendJson(res, 200, {
          ok: true,
          intent: executionStore.getCurrentTradeIntentForCompanion(session),
        });
        return;
      }

      const companionTradeIntentMatch = pathname.match(/^\/api\/v1\/companion\/trade-intents\/([0-9a-f-]{36})$/i);
      if (req.method === 'PATCH' && companionTradeIntentMatch) {
        requireCompanionOrigin(req, config);
        const session = requireCompanionSession(req, store, 'companion:settings:write');
        if (!limiter.allow('trade-draft:' + session.sessionId, 10, 60 * 1000)) {
          throw new HttpError(429, 'TRADE_DRAFT_RATE_LIMITED');
        }
        const body = await readJson(req, config.requestBodyLimitBytes);
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'COMPANION_CONNECTION_REVOKED');
        const symbol = body.symbol || settings.selectedSymbol;
        if (symbol !== settings.selectedSymbol) throw new HttpError(409, 'SYMBOL_NOT_SELECTED');
        const riskLimits = executionStore.getTradeSettings(session.ownerUserId, session.connectionId, symbol);
        if (!riskLimits) throw new HttpError(409, 'TRADE_RISK_LIMITS_NOT_CONFIGURED');
        const symbolInfo = await binance.getSymbolInfo(symbol);
        if (riskLimits.quoteAsset !== symbolInfo.quoteAsset) throw new HttpError(409, 'TRADE_RISK_LIMITS_MARKET_MISMATCH');
        const updated = executionStore.updateTradeIntent(session, companionTradeIntentMatch[1], {
          symbol, side: body.side, price: body.price, quantity: body.quantity,
        });
        if (!updated || updated.ok === false) {
          throw new HttpError(updated?.reason === 'TRADE_INTENT_NOT_EDITABLE' ? 409 : 400,
            updated?.reason || 'ORDER_DRAFT_INVALID');
        }
        sendJson(res, 200, { ok: true, intent: updated, previousPreviewInvalidated: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/trade-intents/current') {
        const capability = requireTradeCapability(req, executionStore, 'trade:read');
        const intent = executionStore.getCurrentTradeIntent(capability);
        sendJson(res, 200, { ok: true, intent });
        return;
      }

      const tradeIntentPreviewMatch = pathname.match(/^\/api\/v1\/trade-intents\/([0-9a-f-]{36})\/preview$/i);
      if (req.method === 'POST' && tradeIntentPreviewMatch) {
        const capability = requireTradeCapability(req, executionStore, 'trade:preview');
        if (!limiter.allow('trade-preview:' + capability.capabilityId, 6, 60 * 1000)) {
          throw new HttpError(429, 'TRADE_PREVIEW_RATE_LIMITED');
        }
        const result = await executionService.createPreview(capability, tradeIntentPreviewMatch[1]);
        if (!result.ok) {
          const status = result.reason === 'TRADE_INTENT_NOT_FOUND' ? 404 :
            result.reason === 'TRADE_SCOPE_REQUIRED' ? 403 : 409;
          throw new HttpError(status, result.reason || 'TRADE_PREVIEW_FAILED');
        }
        sendJson(res, 201, result);
        return;
      }

      const tradePreviewConfirmMatch = pathname.match(/^\/api\/v1\/trade-previews\/([0-9a-f-]{36})\/confirm$/i);
      if (req.method === 'POST' && tradePreviewConfirmMatch) {
        const capability = requireTradeCapability(req, executionStore, 'trade:confirm');
        if (!limiter.allow('trade-confirm:' + capability.capabilityId, 3, 60 * 1000)) {
          throw new HttpError(429, 'TRADE_CONFIRM_RATE_LIMITED');
        }
        const body = await readJson(req, config.requestBodyLimitBytes);
        const allowedKeys = new Set(['confirmationToken', 'idempotencyKey']);
        if (Object.keys(body).some((key) => !allowedKeys.has(key)) ||
            typeof body.confirmationToken !== 'string' || typeof body.idempotencyKey !== 'string') {
          throw new HttpError(400, 'ORDER_CONFIRMATION_INVALID');
        }
        const result = await executionService.confirm(capability, {
          previewId: tradePreviewConfirmMatch[1],
          confirmationToken: body.confirmationToken,
          idempotencyKey: body.idempotencyKey,
        });
        if (!result.ok) {
          const status = result.reason === 'ORDER_NOT_FOUND' ? 404 :
            result.reason === 'TRADE_SCOPE_REQUIRED' || result.reason === 'TRADE_CAPABILITY_REVOKED' ? 403 :
            result.reason === 'TRADE_CAPABILITY_INVALID' ? 401 : 409;
          throw new HttpError(status, result.reason || 'ORDER_CONFIRMATION_FAILED');
        }
        if (!result.duplicate && result.order) sessionContext.invalidateTradingData(capability.connectionId);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/orders') {
        const capability = requireTradeCapability(req, executionStore, 'trade:read');
        sendJson(res, 200, { ok: true, orders: executionStore.listOrders(capability) });
        return;
      }

      const orderCancelMatch = pathname.match(/^\/api\/v1\/orders\/([0-9a-f-]{36})\/cancel$/i);
      if (req.method === 'POST' && orderCancelMatch) {
        const capability = requireTradeCapability(req, executionStore, 'trade:cancel');
        if (!limiter.allow('trade-cancel:' + capability.capabilityId, 3, 60 * 1000)) {
          throw new HttpError(429, 'TRADE_CANCEL_RATE_LIMITED');
        }
        const result = await executionService.cancel(capability, orderCancelMatch[1]);
        if (!result.ok) throw new HttpError(result.reason === 'ORDER_NOT_FOUND' ? 404 : 409, result.reason);
        sessionContext.invalidateTradingData(capability.connectionId);
        sendJson(res, 200, result);
        return;
      }

      const orderMatch = pathname.match(/^\/api\/v1\/orders\/([0-9a-f-]{36})$/i);
      if (req.method === 'GET' && orderMatch) {
        const capability = requireTradeCapability(req, executionStore, 'trade:read');
        const result = await executionService.reconcile(capability, orderMatch[1]);
        if (!result.ok) throw new HttpError(404, result.reason);
        if (result.order?.providerOrderId) sessionContext.invalidateTradingData(capability.connectionId);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/session/context') {
        const session = store.getSession(bearerToken(req));
        if (!session) throw new HttpError(401, 'SESSION_INVALID_OR_EXPIRED');
        if (!session.scopes.includes('session:read')) throw new HttpError(403, 'SESSION_SCOPE_REQUIRED');
        if (!limiter.allow('context:' + session.sessionId, 12, 10 * 1000)) {
          throw new HttpError(429, 'SESSION_CONTEXT_RATE_LIMITED');
        }
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'SESSION_CONNECTION_UNAVAILABLE');
        const requestedSymbol = url.searchParams.get('symbol');
        const symbol = requestedSymbol === null ? settings.selectedSymbol : requestedSymbol;
        if (!/^[A-Z0-9]{3,20}$/.test(symbol)) throw new HttpError(422, 'BINANCE_SYMBOL_INVALID');
        if (symbol !== settings.selectedSymbol) throw new HttpError(409, 'SYMBOL_NOT_SELECTED');
        const context = await sessionContext.getContext({ session, symbol });
        sendJson(res, 200, { ok: true, selectedSymbol: settings.selectedSymbol, ...context });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/v1/session') {
        const session = store.getSession(bearerToken(req));
        if (!session) throw new HttpError(401, 'SESSION_INVALID_OR_EXPIRED');
        const settings = store.getCompanionSettings(session.connectionId);
        if (!settings) throw new HttpError(401, 'SESSION_CONNECTION_UNAVAILABLE');
        sendJson(res, 200, {
          ok: true,
          session: {
            sessionId: session.sessionId,
            scopes: session.scopes,
            expiresAt: session.expiresAt,
            selectedSymbol: settings.selectedSymbol,
          },
          account: session.account,
          g2ClientReceivesApiSecret: false,
        });
        return;
      }

      if (req.method === 'DELETE' && pathname === '/api/v1/session') {
        const token = bearerToken(req);
        if (!token || !store.revokeSession(token)) throw new HttpError(401, 'SESSION_INVALID_OR_EXPIRED');
        sendJson(res, 200, { ok: true, status: 'REVOKED' });
        return;
      }

      throw new HttpError(404, 'NOT_FOUND');
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof Auth0AuthenticationError) {
        sendJson(res, error.status, { ok: false, error: error.code });
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { ok: false, error: error.code });
        return;
      }
      if (error instanceof BinanceGatewayError) {
        sendJson(res, error.status, { ok: false, error: error.code });
        return;
      }
      sendJson(res, 500, { ok: false, error: 'INTERNAL_ERROR' });
    }
  });

  server.telegramService = telegramApp;
  server.telegramStore = telegramDataStore;
  server.executionStore = executionStore;
  server.on('close', () => { void telegramApp.stop(); });
  return server;
}
