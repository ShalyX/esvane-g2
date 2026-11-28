import { randomUUID } from 'node:crypto';
import {
  constantTimeHexEqual,
  maskApiKey,
  pairingCodeHash,
  randomPairingCode,
  randomToken,
  sha256,
} from './crypto.js';

const iso = (milliseconds = Date.now()) => new Date(milliseconds).toISOString();
const COMPANION_SCOPES = ['companion:settings:read', 'companion:settings:write'];
const COMPANION_ACCESS_TTL_SECONDS = 10 * 60;
const COMPANION_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

function validSymbol(symbol) {
  return typeof symbol === 'string' && /^[A-Z0-9]{3,20}$/.test(symbol);
}

function validPositiveDecimal(value) {
  if (typeof value !== 'string' || value.length > 40) return false;
  const match = value.match(/^(?:0|[1-9]\d*)(?:\.(\d+))?$/);
  if (!match || (match[1] && match[1].length > 18)) return false;
  return /[1-9]/.test(value.replace('.', ''));
}

export class SpotGuardStore {
  constructor({ db, vault, pairingPepper, clock = () => Date.now() }) {
    this.db = db;
    this.vault = vault;
    this.pairingPepper = pairingPepper;
    this.clock = clock;
  }

  resolveOrCreateUserIdentity({ provider, providerSubject }) {
    if (typeof provider !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(provider) ||
        typeof providerSubject !== 'string' || !providerSubject || providerSubject.length > 512) {
      throw new TypeError('USER_IDENTITY_INVALID');
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare(
        'SELECT u.id, u.status FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.provider_subject = ?'
      ).get(provider, providerSubject);
      if (existing) {
        if (existing.status !== 'ACTIVE') throw new Error('USER_NOT_ACTIVE');
        this.db.exec('COMMIT');
        return { userId: existing.id, provider, providerSubject, created: false };
      }
      const now = iso(this.clock());
      const userId = randomUUID();
      const identityId = randomUUID();
      this.db.prepare("INSERT INTO users (id, status, created_at, updated_at) VALUES (?, 'ACTIVE', ?, ?)")
        .run(userId, now, now);
      this.db.prepare('INSERT INTO user_identities (id, user_id, provider, provider_subject, verified_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(identityId, userId, provider, providerSubject, now, now);
      this.db.exec('COMMIT');
      return { userId, provider, providerSubject, created: true };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  createOwnedConnection({ ownerUserId, apiKey, apiSecret, account, setupTokenTtlSeconds = 900 }) {
    const owner = this.db.prepare("SELECT id FROM users WHERE id = ? AND status = 'ACTIVE'").get(ownerUserId);
    if (!owner) throw new TypeError('OWNER_USER_INVALID');
    const id = randomUUID();
    const now = this.clock();
    const connectedAt = iso(now);
    const keyEnvelope = this.vault.encrypt(apiKey, 'binance:' + id + ':api-key');
    const secretEnvelope = this.vault.encrypt(apiSecret, 'binance:' + id + ':api-secret');
    const setupToken = randomToken();
    const expiresAt = iso(now + setupTokenTtlSeconds * 1000);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare("UPDATE exchange_connections SET status = 'REVOKED', api_key_ciphertext = '', api_key_nonce = '', api_key_tag = '', api_secret_ciphertext = '', api_secret_nonce = '', api_secret_tag = '' WHERE owner_user_id = ? AND status = 'ACTIVE'")
        .run(ownerUserId);
      this.db.prepare('UPDATE device_sessions SET revoked_at = ? WHERE owner_user_id = ? AND revoked_at IS NULL').run(connectedAt, ownerUserId);
      this.db.prepare('UPDATE setup_tokens SET revoked_at = ? WHERE owner_user_id = ? AND revoked_at IS NULL').run(connectedAt, ownerUserId);
      const oldSessions = this.db.prepare('SELECT id FROM companion_sessions WHERE owner_user_id = ? AND revoked_at IS NULL').all(ownerUserId);
      for (const row of oldSessions) this._revokeCompanionSessionInTransaction(row.id, connectedAt);
      this.db.prepare('UPDATE price_alerts SET enabled = 0, updated_at = ? WHERE owner_user_id = ? AND enabled = 1').run(connectedAt, ownerUserId);
      this.db.prepare('UPDATE device_trade_capabilities SET revoked_at = COALESCE(revoked_at, ?) WHERE owner_user_id = ? AND revoked_at IS NULL').run(connectedAt, ownerUserId);
      this.db.prepare('UPDATE paired_devices SET trade_enabled = 0, revoked_at = COALESCE(revoked_at, ?) WHERE owner_user_id = ? AND revoked_at IS NULL').run(connectedAt, ownerUserId);

      this.db.prepare("INSERT INTO exchange_connections (id, owner_user_id, provider, environment, api_key_ciphertext, api_key_nonce, api_key_tag, api_secret_ciphertext, api_secret_nonce, api_secret_tag, encryption_version, masked_api_key, account_uid, permissions_json, can_trade, trade_permission_verified, connected_at, status) VALUES (?, ?, 'BINANCE', 'SPOT_TESTNET', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'ACTIVE')").run(
        id, ownerUserId,
        keyEnvelope.ciphertext, keyEnvelope.nonce, keyEnvelope.tag,
        secretEnvelope.ciphertext, secretEnvelope.nonce, secretEnvelope.tag,
        keyEnvelope.version,
        maskApiKey(apiKey),
        account.uid == null ? null : String(account.uid),
        JSON.stringify(account.permissions),
        account.canTrade ? 1 : 0,
        connectedAt,
      );
      this.db.prepare('INSERT INTO setup_tokens (token_hash, connection_id, owner_user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(sha256(setupToken), id, ownerUserId, connectedAt, expiresAt);
      this.db.prepare('INSERT INTO companion_preferences (connection_id, owner_user_id, selected_symbol, updated_at) VALUES (?, ?, ?, ?)')
        .run(id, ownerUserId, 'BTCUSDT', connectedAt);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return {
      connectionId: id,
      setupToken,
      setupTokenExpiresAt: expiresAt,
      connectedAt,
      maskedApiKey: maskApiKey(apiKey),
      account: this.getConnectionSummary(id),
    };
  }

  getIdentityConnectionState(ownerUserId) {
    const owner = this.db.prepare("SELECT id FROM users WHERE id = ? AND status = 'ACTIVE'").get(ownerUserId);
    if (!owner) throw new TypeError('OWNER_USER_INVALID');
    const owned = this.db.prepare("SELECT id FROM exchange_connections WHERE owner_user_id = ? AND status = 'ACTIVE' LIMIT 1")
      .get(ownerUserId);
    const unclaimed = this.db.prepare("SELECT COUNT(*) AS count FROM exchange_connections WHERE owner_user_id IS NULL AND status = 'ACTIVE'")
      .get().count;
    return {
      hasOwnedActiveConnection: Boolean(owned),
      unclaimedActiveConnectionCount: unclaimed,
      legacyConnectionAvailable: unclaimed === 1,
    };
  }

  claimLegacyConnection(ownerUserId, { setupTokenTtlSeconds = 900 } = {}) {
    const state = this.getIdentityConnectionState(ownerUserId);
    if (state.hasOwnedActiveConnection) return { ok: false, reason: 'OWNER_ALREADY_HAS_ACTIVE_CONNECTION' };
    if (state.unclaimedActiveConnectionCount !== 1) {
      return { ok: false, reason: state.unclaimedActiveConnectionCount === 0
        ? 'LEGACY_CONNECTION_NOT_FOUND'
        : 'LEGACY_CONNECTION_AMBIGUOUS' };
    }

    const setupToken = randomToken();
    this.db.exec('BEGIN IMMEDIATE');
    let connectionId = null;
    try {
      const owner = this.db.prepare("SELECT id FROM users WHERE id = ? AND status = 'ACTIVE'").get(ownerUserId);
      const activeOwned = this.db.prepare("SELECT id FROM exchange_connections WHERE owner_user_id = ? AND status = 'ACTIVE' LIMIT 1")
        .get(ownerUserId);
      const unclaimed = this.db.prepare("SELECT id FROM exchange_connections WHERE owner_user_id IS NULL AND status = 'ACTIVE'")
        .all();
      if (!owner || activeOwned || unclaimed.length !== 1) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: !owner ? 'OWNER_USER_INVALID' :
          activeOwned ? 'OWNER_ALREADY_HAS_ACTIVE_CONNECTION' : 'LEGACY_CONNECTION_AMBIGUOUS' };
      }
      connectionId = unclaimed[0].id;
      const now = iso(this.clock());
      const setupTokenExpiresAt = iso(this.clock() + setupTokenTtlSeconds * 1000);
      const claimed = this.db.prepare("UPDATE exchange_connections SET owner_user_id = ? WHERE id = ? AND owner_user_id IS NULL AND status = 'ACTIVE'")
        .run(ownerUserId, connectionId);
      if (Number(claimed.changes) !== 1) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'LEGACY_CONNECTION_CLAIM_CONFLICT' };
      }
      for (const table of ['setup_tokens', 'pairing_challenges', 'device_sessions',
        'companion_sessions', 'companion_preferences', 'price_alerts']) {
        this.db.prepare('UPDATE ' + table + ' SET owner_user_id = ? WHERE connection_id = ? AND owner_user_id IS NULL')
          .run(ownerUserId, connectionId);
      }
      this.db.prepare(`INSERT OR IGNORE INTO paired_devices (id, owner_user_id, device_session_id, label, trade_enabled, created_at, revoked_at, last_seen_at)
        SELECT lower(hex(randomblob(16))), ?, s.id,
          COALESCE((SELECT p.device_label FROM pairing_challenges p WHERE p.session_id = s.id ORDER BY p.created_at DESC LIMIT 1), 'Even Realities G2'),
          0, s.created_at, s.revoked_at, s.last_seen_at
        FROM device_sessions s WHERE s.connection_id = ? AND s.owner_user_id = ?`).run(ownerUserId, connectionId, ownerUserId);
      this.db.prepare('INSERT INTO setup_tokens (token_hash, connection_id, owner_user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
        .run(sha256(setupToken), connectionId, ownerUserId, now, setupTokenExpiresAt);
      this.db.exec('COMMIT');
      return {
        ok: true,
        connection: this.getConnectionSummary(connectionId),
        claimedAt: now,
        setupToken,
        setupTokenExpiresAt,
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  createConnection({ apiKey, apiSecret, account, setupTokenTtlSeconds = 900 }) {
    const id = randomUUID();
    const now = this.clock();
    const connectedAt = iso(now);
    const keyEnvelope = this.vault.encrypt(apiKey, 'binance:' + id + ':api-key');
    const secretEnvelope = this.vault.encrypt(apiSecret, 'binance:' + id + ':api-secret');
    const setupToken = randomToken();
    const expiresAt = iso(now + setupTokenTtlSeconds * 1000);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare("UPDATE exchange_connections SET status = 'REVOKED', api_key_ciphertext = '', api_key_nonce = '', api_key_tag = '', api_secret_ciphertext = '', api_secret_nonce = '', api_secret_tag = '' WHERE status = 'ACTIVE'").run();
      this.db.prepare('UPDATE device_sessions SET revoked_at = ? WHERE revoked_at IS NULL').run(connectedAt);
      this.db.prepare('UPDATE setup_tokens SET revoked_at = ? WHERE revoked_at IS NULL').run(connectedAt);
      this.db.prepare('UPDATE companion_sessions SET revoked_at = ? WHERE revoked_at IS NULL').run(connectedAt);
      this.db.prepare('UPDATE companion_access_tokens SET revoked_at = ? WHERE revoked_at IS NULL').run(connectedAt);
      this.db.prepare('UPDATE companion_refresh_tokens SET revoked_at = ? WHERE revoked_at IS NULL').run(connectedAt);
      this.db.prepare('UPDATE price_alerts SET enabled = 0, updated_at = ? WHERE enabled = 1').run(connectedAt);

      this.db.prepare("INSERT INTO exchange_connections (id, provider, environment, api_key_ciphertext, api_key_nonce, api_key_tag, api_secret_ciphertext, api_secret_nonce, api_secret_tag, encryption_version, masked_api_key, account_uid, permissions_json, can_trade, trade_permission_verified, connected_at, status) VALUES (?, 'BINANCE', 'SPOT_TESTNET', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'ACTIVE')").run(
        id,
        keyEnvelope.ciphertext, keyEnvelope.nonce, keyEnvelope.tag,
        secretEnvelope.ciphertext, secretEnvelope.nonce, secretEnvelope.tag,
        keyEnvelope.version,
        maskApiKey(apiKey),
        account.uid == null ? null : String(account.uid),
        JSON.stringify(account.permissions),
        account.canTrade ? 1 : 0,
        connectedAt,
      );

      this.db.prepare('INSERT INTO setup_tokens (token_hash, connection_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(sha256(setupToken), id, connectedAt, expiresAt);
      this.db.prepare('INSERT INTO companion_preferences (connection_id, selected_symbol, updated_at) VALUES (?, ?, ?)')
        .run(id, 'BTCUSDT', connectedAt);

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return {
      connectionId: id,
      setupToken,
      setupTokenExpiresAt: expiresAt,
      connectedAt,
      maskedApiKey: maskApiKey(apiKey),
      account: this.getConnectionSummary(id),
    };
  }

  getConnectionSummary(connectionId) {
    const row = this.db.prepare('SELECT id, provider, environment, masked_api_key, account_uid, permissions_json, can_trade, trade_permission_verified, connected_at, status FROM exchange_connections WHERE id = ?').get(connectionId);
    if (!row) return null;
    return {
      connectionId: row.id,
      provider: row.provider,
      environment: row.environment,
      maskedApiKey: row.masked_api_key,
      accountReference: row.account_uid ? '…' + row.account_uid.slice(-4) : null,
      permissions: JSON.parse(row.permissions_json),
      canTrade: row.can_trade === 1,
      tradePermissionVerified: row.trade_permission_verified === 1,
      connectedAt: row.connected_at,
      status: row.status,
    };
  }

  getActiveCredentials() {
    const row = this.db.prepare('SELECT id, api_key_ciphertext, api_key_nonce, api_key_tag, api_secret_ciphertext, api_secret_nonce, api_secret_tag, encryption_version FROM exchange_connections WHERE provider = ? AND environment = ? AND status = ? AND owner_user_id IS NULL ORDER BY connected_at DESC LIMIT 1').get('BINANCE', 'SPOT_TESTNET', 'ACTIVE');
    if (!row) return null;

    const key = this.vault.decrypt({
      version: row.encryption_version,
      ciphertext: row.api_key_ciphertext,
      nonce: row.api_key_nonce,
      tag: row.api_key_tag,
    }, 'binance:' + row.id + ':api-key');

    const secret = this.vault.decrypt({
      version: row.encryption_version,
      ciphertext: row.api_secret_ciphertext,
      nonce: row.api_secret_nonce,
      tag: row.api_secret_tag,
    }, 'binance:' + row.id + ':api-secret');

    return { connectionId: row.id, apiKey: key, apiSecret: secret };
  }

  getConnectionCredentials(connectionId) {
    if (typeof connectionId !== 'string' || connectionId.length < 10) return null;
    const row = this.db.prepare('SELECT id, api_key_ciphertext, api_key_nonce, api_key_tag, api_secret_ciphertext, api_secret_nonce, api_secret_tag, encryption_version FROM exchange_connections WHERE id = ? AND provider = ? AND environment = ? AND status = ?')
      .get(connectionId, 'BINANCE', 'SPOT_TESTNET', 'ACTIVE');
    if (!row) return null;

    let apiKey = null;
    let apiSecret = null;
    try {
      apiKey = this.vault.decrypt({
        version: row.encryption_version,
        ciphertext: row.api_key_ciphertext,
        nonce: row.api_key_nonce,
        tag: row.api_key_tag,
      }, 'binance:' + row.id + ':api-key');
      apiSecret = this.vault.decrypt({
        version: row.encryption_version,
        ciphertext: row.api_secret_ciphertext,
        nonce: row.api_secret_nonce,
        tag: row.api_secret_tag,
      }, 'binance:' + row.id + ':api-secret');
      return { connectionId: row.id, apiKey, apiSecret };
    } catch (error) {
      apiKey?.fill(0);
      apiSecret?.fill(0);
      throw error;
    }
  }

  _revokeCompanionSessionInTransaction(sessionId, now) {
    this.db.prepare('UPDATE companion_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?')
      .run(now, sessionId);
    this.db.prepare('UPDATE companion_access_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE session_id = ?')
      .run(now, sessionId);
    this.db.prepare('UPDATE companion_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE session_id = ?')
      .run(now, sessionId);
  }

  createCompanionSession(setupToken) {
    const setup = this.getSetupConnection(setupToken);
    if (!setup) return null;

    const now = this.clock();
    const createdAt = iso(now);
    const sessionId = randomUUID();
    const accessToken = randomToken();
    const refreshToken = randomToken();
    const accessExpiresAt = iso(now + COMPANION_ACCESS_TTL_SECONDS * 1000);
    const sessionExpiresAt = iso(now + COMPANION_SESSION_TTL_SECONDS * 1000);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const connection = this.db.prepare("SELECT id FROM exchange_connections WHERE id = ? AND status = 'ACTIVE'")
        .get(setup.connectionId);
      if (!connection) {
        this.db.exec('ROLLBACK');
        return null;
      }

      const oldSessions = this.db.prepare('SELECT id FROM companion_sessions WHERE connection_id = ? AND revoked_at IS NULL')
        .all(setup.connectionId);
      for (const row of oldSessions) this._revokeCompanionSessionInTransaction(row.id, createdAt);

      this.db.prepare('INSERT INTO companion_sessions (id, connection_id, owner_user_id, scopes_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(sessionId, setup.connectionId, setup.ownerUserId, JSON.stringify(COMPANION_SCOPES), createdAt, sessionExpiresAt);
      this.db.prepare('INSERT INTO companion_access_tokens (token_hash, session_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(sha256(accessToken), sessionId, createdAt, accessExpiresAt);
      this.db.prepare('INSERT INTO companion_refresh_tokens (token_hash, session_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(sha256(refreshToken), sessionId, createdAt, sessionExpiresAt);

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return {
      sessionId,
      connectionId: setup.connectionId,
      scopes: COMPANION_SCOPES,
      accessToken,
      accessExpiresAt,
      refreshToken,
      refreshExpiresAt: sessionExpiresAt,
    };
  }

  getCompanionSession(accessToken) {
    if (typeof accessToken !== 'string' || accessToken.length < 20) return null;
    const row = this.db.prepare('SELECT a.session_id, a.expires_at AS access_expires_at, a.revoked_at AS access_revoked_at, s.connection_id, s.owner_user_id, s.scopes_json, s.expires_at AS session_expires_at, s.revoked_at AS session_revoked_at, c.status AS connection_status FROM companion_access_tokens a JOIN companion_sessions s ON s.id = a.session_id JOIN exchange_connections c ON c.id = s.connection_id WHERE a.token_hash = ?')
      .get(sha256(accessToken));
    if (!row || row.access_revoked_at || row.session_revoked_at || row.connection_status !== 'ACTIVE') return null;
    if (Date.parse(row.access_expires_at) <= this.clock()) return null;
    if (Date.parse(row.session_expires_at) <= this.clock()) {
      this.revokeCompanionSession(row.session_id);
      return null;
    }

    this.db.prepare('UPDATE companion_sessions SET last_seen_at = ? WHERE id = ?').run(iso(this.clock()), row.session_id);
    return {
      sessionId: row.session_id,
      connectionId: row.connection_id,
      ownerUserId: row.owner_user_id || null,
      scopes: JSON.parse(row.scopes_json),
      expiresAt: row.access_expires_at,
      sessionExpiresAt: row.session_expires_at,
    };
  }

  rotateCompanionSession(refreshToken) {
    if (typeof refreshToken !== 'string' || refreshToken.length < 20) return null;
    const now = this.clock();
    const nowIso = iso(now);
    const tokenHash = sha256(refreshToken);
    const accessToken = randomToken();
    const nextRefreshToken = randomToken();
    const accessExpiresAt = iso(now + COMPANION_ACCESS_TTL_SECONDS * 1000);
    const nextRefreshHash = sha256(nextRefreshToken);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT r.session_id, r.expires_at AS refresh_expires_at, r.used_at, r.revoked_at AS refresh_revoked_at, s.connection_id, s.expires_at AS session_expires_at, s.revoked_at AS session_revoked_at, c.status AS connection_status FROM companion_refresh_tokens r JOIN companion_sessions s ON s.id = r.session_id JOIN exchange_connections c ON c.id = s.connection_id WHERE r.token_hash = ?')
        .get(tokenHash);
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }

      if (row.used_at) {
        this._revokeCompanionSessionInTransaction(row.session_id, nowIso);
        this.db.exec('COMMIT');
        return { ok: false, reason: 'COMPANION_REFRESH_TOKEN_REUSE' };
      }
      if (row.refresh_revoked_at || row.session_revoked_at || row.connection_status !== 'ACTIVE' ||
          Date.parse(row.refresh_expires_at) <= now || Date.parse(row.session_expires_at) <= now) {
        this._revokeCompanionSessionInTransaction(row.session_id, nowIso);
        this.db.exec('COMMIT');
        return { ok: false, reason: 'COMPANION_SESSION_EXPIRED' };
      }

      const updated = this.db.prepare('UPDATE companion_refresh_tokens SET used_at = ?, replaced_by_hash = ? WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL')
        .run(nowIso, nextRefreshHash, tokenHash);
      if (Number(updated.changes) !== 1) {
        this._revokeCompanionSessionInTransaction(row.session_id, nowIso);
        this.db.exec('COMMIT');
        return { ok: false, reason: 'COMPANION_REFRESH_TOKEN_REUSE' };
      }

      this.db.prepare('INSERT INTO companion_access_tokens (token_hash, session_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(sha256(accessToken), row.session_id, nowIso, accessExpiresAt);
      this.db.prepare('INSERT INTO companion_refresh_tokens (token_hash, session_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(nextRefreshHash, row.session_id, nowIso, row.session_expires_at);
      this.db.prepare('UPDATE companion_sessions SET last_seen_at = ? WHERE id = ?')
        .run(nowIso, row.session_id);
      this.db.exec('COMMIT');

      return {
        ok: true,
        sessionId: row.session_id,
        connectionId: row.connection_id,
        scopes: COMPANION_SCOPES,
        accessToken,
        accessExpiresAt,
        refreshToken: nextRefreshToken,
        refreshExpiresAt: row.session_expires_at,
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  revokeCompanionSession(sessionId) {
    if (typeof sessionId !== 'string') return false;
    const exists = this.db.prepare('SELECT id FROM companion_sessions WHERE id = ?').get(sessionId);
    if (!exists) return false;
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this._revokeCompanionSessionInTransaction(sessionId, now);
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  revokeCompanionSessionByRefreshToken(refreshToken) {
    if (typeof refreshToken !== 'string' || refreshToken.length < 20) return false;
    const row = this.db.prepare('SELECT session_id FROM companion_refresh_tokens WHERE token_hash = ?')
      .get(sha256(refreshToken));
    return row ? this.revokeCompanionSession(row.session_id) : false;
  }

  revokeCompanionSessionByAccessToken(accessToken) {
    if (typeof accessToken !== 'string' || accessToken.length < 20) return false;
    const row = this.db.prepare('SELECT session_id FROM companion_access_tokens WHERE token_hash = ?')
      .get(sha256(accessToken));
    return row ? this.revokeCompanionSession(row.session_id) : false;
  }

  getCompanionSettings(connectionId) {
    const connection = this.db.prepare("SELECT id FROM exchange_connections WHERE id = ? AND status = 'ACTIVE'")
      .get(connectionId);
    if (!connection) return null;
    const preference = this.db.prepare('SELECT selected_symbol FROM companion_preferences WHERE connection_id = ?')
      .get(connectionId);
    const alerts = this.db.prepare('SELECT id, symbol, direction, target_price, enabled, created_at, updated_at FROM price_alerts WHERE connection_id = ? ORDER BY created_at DESC')
      .all(connectionId).map((row) => ({
        alertId: row.id,
        symbol: row.symbol,
        direction: row.direction,
        targetPrice: row.target_price,
        enabled: row.enabled === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    return {
      selectedSymbol: preference?.selected_symbol || 'BTCUSDT',
      alerts,
    };
  }

  saveSelectedSymbol(connectionId, symbol) {
    if (!validSymbol(symbol)) return null;
    const connection = this.db.prepare("SELECT id FROM exchange_connections WHERE id = ? AND status = 'ACTIVE'")
      .get(connectionId);
    if (!connection) return null;
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO companion_preferences (connection_id, selected_symbol, updated_at) VALUES (?, ?, ?) ON CONFLICT(connection_id) DO UPDATE SET selected_symbol = excluded.selected_symbol, updated_at = excluded.updated_at')
        .run(connectionId, symbol, now);
      // Rules for the previous pair remain visible but are disabled rather than silently unmonitored.
      this.db.prepare('UPDATE price_alerts SET enabled = 0, updated_at = ? WHERE connection_id = ? AND symbol <> ? AND enabled = 1')
        .run(now, connectionId, symbol);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.getCompanionSettings(connectionId);
  }

  createPriceAlert(connectionId, { symbol, direction, targetPrice }) {
    if (!validSymbol(symbol) || !['ABOVE', 'BELOW'].includes(direction) || !validPositiveDecimal(targetPrice)) return null;
    const settings = this.getCompanionSettings(connectionId);
    if (!settings || settings.selectedSymbol !== symbol) return null;
    const count = this.db.prepare('SELECT COUNT(*) AS count FROM price_alerts WHERE connection_id = ?')
      .get(connectionId).count;
    if (count >= 20) return null;
    const id = randomUUID();
    const now = iso(this.clock());
    this.db.prepare('INSERT INTO price_alerts (id, connection_id, symbol, direction, target_price, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)')
      .run(id, connectionId, symbol, direction, targetPrice, now, now);
    return this.getCompanionSettings(connectionId).alerts.find((alert) => alert.alertId === id) || null;
  }

  setPriceAlertEnabled(connectionId, alertId, enabled) {
    if (typeof enabled !== 'boolean') return null;
    const row = this.db.prepare('SELECT id, symbol FROM price_alerts WHERE id = ? AND connection_id = ?')
      .get(alertId, connectionId);
    if (!row) return null;
    const settings = this.getCompanionSettings(connectionId);
    if (enabled && (!settings || settings.selectedSymbol !== row.symbol)) return null;
    this.db.prepare('UPDATE price_alerts SET enabled = ?, updated_at = ? WHERE id = ? AND connection_id = ?')
      .run(enabled ? 1 : 0, iso(this.clock()), alertId, connectionId);
    return this.getCompanionSettings(connectionId).alerts.find((alert) => alert.alertId === alertId) || null;
  }

  deletePriceAlert(connectionId, alertId) {
    const result = this.db.prepare('DELETE FROM price_alerts WHERE id = ? AND connection_id = ?')
      .run(alertId, connectionId);
    return Number(result.changes) === 1;
  }

  getSetupConnection(setupToken) {
    if (typeof setupToken !== 'string' || setupToken.length < 20) return null;
    const row = this.db.prepare('SELECT s.connection_id, s.owner_user_id, s.expires_at, c.status FROM setup_tokens s JOIN exchange_connections c ON c.id = s.connection_id WHERE s.token_hash = ? AND s.revoked_at IS NULL').get(sha256(setupToken));
    if (!row || row.status !== 'ACTIVE' || Date.parse(row.expires_at) <= this.clock()) return null;
    return { connectionId: row.connection_id, ownerUserId: row.owner_user_id || null };
  }

  createPairingChallenge({ deviceLabel = 'Even Realities G2', ttlSeconds = 300 } = {}) {
    const id = randomUUID();
    const now = this.clock();
    const createdAt = iso(now);
    const expiresAt = iso(now + ttlSeconds * 1000);
    const pollToken = randomToken();
    let code = randomPairingCode();
    let codeHash = pairingCodeHash(this.pairingPepper, code);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const existing = this.db.prepare('SELECT id FROM pairing_challenges WHERE code_hash = ?').get(codeHash);
      if (!existing) break;
      code = randomPairingCode();
      codeHash = pairingCodeHash(this.pairingPepper, code);
    }

    this.db.prepare("INSERT INTO pairing_challenges (id, code_hash, poll_token_hash, device_label, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'PENDING', ?, ?)")
      .run(id, codeHash, sha256(pollToken), String(deviceLabel).slice(0, 48), createdAt, expiresAt);

    return { challengeId: id, pairingCode: code, pollToken, expiresAt };
  }

  approvePairing({ setupToken, pairingCode, sessionTtlSeconds = 2_592_000 }) {
    const setup = this.getSetupConnection(setupToken);
    if (!setup) return { ok: false, reason: 'SETUP_SESSION_INVALID' };
    return this.#approvePairingForConnection(setup, pairingCode, sessionTtlSeconds);
  }

  approveCompanionPairing({ companionSession, pairingCode, recoverDraft, sessionTtlSeconds = 2_592_000 }) {
    return this.#approvePairingForConnection(companionSession, pairingCode, sessionTtlSeconds, recoverDraft);
  }

  #approvePairingForConnection(connection, pairingCode, sessionTtlSeconds, recoverDraft = false) {
    if (typeof pairingCode !== 'string' || !/^\d{8}$/.test(pairingCode)) {
      return { ok: false, reason: 'PAIRING_CODE_INVALID' };
    }

    const codeHash = pairingCodeHash(this.pairingPepper, pairingCode);
    const challenge = this.db.prepare('SELECT id, status, expires_at, device_label FROM pairing_challenges WHERE code_hash = ?').get(codeHash);
    if (!challenge || challenge.status !== 'PENDING') return { ok: false, reason: 'PAIRING_CODE_INVALID' };
    if (Date.parse(challenge.expires_at) <= this.clock()) {
      this.db.prepare("UPDATE pairing_challenges SET status = 'EXPIRED' WHERE id = ?").run(challenge.id);
      return { ok: false, reason: 'PAIRING_CODE_EXPIRED' };
    }

    const sessionId = randomUUID();
    const sessionToken = randomToken();
    const createdAt = iso(this.clock());
    const sessionExpiresAt = iso(this.clock() + sessionTtlSeconds * 1000);
    const delivery = this.vault.encrypt(sessionToken, 'pairing-delivery:' + challenge.id + ':' + sessionId);
    const deliveryExpiresAt = iso(this.clock() + 5 * 60 * 1000);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO device_sessions (id, connection_id, owner_user_id, token_hash, scopes_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(sessionId, connection.connectionId, connection.ownerUserId, sha256(sessionToken), JSON.stringify(['session:read']), createdAt, sessionExpiresAt);
      if (connection.ownerUserId) {
        const deviceId = randomUUID();
        this.db.prepare('INSERT INTO paired_devices (id, owner_user_id, device_session_id, label, trade_enabled, created_at) VALUES (?, ?, ?, ?, 0, ?)')
          .run(deviceId, connection.ownerUserId, sessionId, challenge.device_label, createdAt);
        if (recoverDraft) {
          const draft = this.db.prepare(`SELECT id FROM trade_intents WHERE owner_user_id = ?
            AND connection_id = ? AND status IN ('DRAFT','AWAITING_G2_CONFIRMATION')
            ORDER BY created_at DESC LIMIT 1`).get(connection.ownerUserId, connection.connectionId);
          if (draft) {
            this.db.prepare(`UPDATE trade_previews SET status = 'INVALIDATED'
              WHERE intent_id = ? AND status = 'AWAITING_G2_CONFIRMATION'`).run(draft.id);
            this.db.prepare(`UPDATE trade_intents SET paired_device_id = ?, status = 'DRAFT', updated_at = ?
              WHERE id = ?`).run(deviceId, createdAt, draft.id);
          }
        }
      }
      const updated = this.db.prepare("UPDATE pairing_challenges SET status = 'APPROVED', connection_id = ?, owner_user_id = ?, session_id = ?, delivery_ciphertext = ?, delivery_nonce = ?, delivery_tag = ?, delivery_expires_at = ? WHERE id = ? AND status = 'PENDING'")
        .run(connection.connectionId, connection.ownerUserId, sessionId, delivery.ciphertext, delivery.nonce, delivery.tag, deliveryExpiresAt, challenge.id);
      if (Number(updated.changes) !== 1) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'PAIRING_CODE_INVALID' };
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return { ok: true, status: 'APPROVED', deviceLabel: challenge.device_label, sessionExpiresAt };
  }

  pollPairing({ challengeId, pollToken }) {
    if (typeof pollToken !== 'string' || pollToken.length < 20) {
      return { ok: false, reason: 'PAIRING_CHALLENGE_INVALID' };
    }
    const row = this.db.prepare('SELECT id, poll_token_hash, status, expires_at, connection_id, session_id, delivery_ciphertext, delivery_nonce, delivery_tag, delivery_expires_at FROM pairing_challenges WHERE id = ?').get(challengeId);
    if (!row || !constantTimeHexEqual(row.poll_token_hash, sha256(pollToken))) {
      return { ok: false, reason: 'PAIRING_CHALLENGE_INVALID' };
    }

    if (row.status === 'PENDING' && Date.parse(row.expires_at) <= this.clock()) {
      this.db.prepare("UPDATE pairing_challenges SET status = 'EXPIRED' WHERE id = ?").run(challengeId);
      return { ok: true, status: 'EXPIRED' };
    }
    if (row.status === 'PENDING') return { ok: true, status: 'PENDING', expiresAt: row.expires_at };
    if (row.status === 'EXPIRED') return { ok: true, status: 'EXPIRED' };

    const account = this.getConnectionSummary(row.connection_id);
    if (!account || account.status !== 'ACTIVE') {
      if (row.session_id) this.db.prepare('UPDATE device_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(iso(this.clock()), row.session_id);
      this.db.prepare("UPDATE pairing_challenges SET status = 'EXPIRED', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL WHERE id = ?").run(challengeId);
      return { ok: true, status: 'EXPIRED' };
    }

    if (row.status === 'APPROVED') {
      const session = this.db.prepare('SELECT expires_at, revoked_at FROM device_sessions WHERE id = ?').get(row.session_id);
      const deliveryValid = row.delivery_ciphertext && row.delivery_expires_at && Date.parse(row.delivery_expires_at) > this.clock();
      const sessionValid = session && !session.revoked_at && Date.parse(session.expires_at) > this.clock();
      if (!deliveryValid || !sessionValid) {
        this.db.prepare('UPDATE device_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(iso(this.clock()), row.session_id);
        this.db.prepare("UPDATE pairing_challenges SET status = 'EXPIRED', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL WHERE id = ?").run(challengeId);
        return { ok: true, status: 'EXPIRED' };
      }

      const sessionToken = this.vault.decrypt({
        version: 1,
        ciphertext: row.delivery_ciphertext,
        nonce: row.delivery_nonce,
        tag: row.delivery_tag,
      }, 'pairing-delivery:' + row.id + ':' + row.session_id).toString('utf8');
      return { ok: true, status: 'PAIRED', sessionToken, sessionExpiresAt: session.expires_at, account };
    }

    return { ok: true, status: 'PAIRED', sessionToken: null, account };
  }

  acknowledgePairing({ challengeId, pollToken }) {
    if (typeof pollToken !== 'string' || pollToken.length < 20) return false;
    const row = this.db.prepare('SELECT poll_token_hash, status FROM pairing_challenges WHERE id = ?').get(challengeId);
    if (!row || !constantTimeHexEqual(row.poll_token_hash, sha256(pollToken))) return false;
    if (row.status === 'DELIVERED') return true;
    if (row.status !== 'APPROVED') return false;
    const result = this.db.prepare("UPDATE pairing_challenges SET status = 'DELIVERED', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL, delivered_at = ? WHERE id = ? AND status = 'APPROVED'")
      .run(iso(this.clock()), challengeId);
    return Number(result.changes) === 1;
  }

  getSession(sessionToken) {
    if (typeof sessionToken !== 'string' || sessionToken.length < 20) return null;
    const row = this.db.prepare('SELECT s.id, s.connection_id, s.owner_user_id, s.scopes_json, s.expires_at, s.revoked_at, c.status AS connection_status, p.id AS paired_device_id FROM device_sessions s JOIN exchange_connections c ON c.id = s.connection_id LEFT JOIN paired_devices p ON p.device_session_id = s.id AND p.owner_user_id = s.owner_user_id WHERE s.token_hash = ?')
      .get(sha256(sessionToken));
    if (!row || row.revoked_at || row.connection_status !== 'ACTIVE' || Date.parse(row.expires_at) <= this.clock()) return null;

    this.db.prepare('UPDATE device_sessions SET last_seen_at = ? WHERE id = ?').run(iso(this.clock()), row.id);
    return {
      sessionId: row.id,
      connectionId: row.connection_id,
      ownerUserId: row.owner_user_id || null,
      pairedDeviceId: row.paired_device_id || null,
      scopes: JSON.parse(row.scopes_json),
      expiresAt: row.expires_at,
      account: this.getConnectionSummary(row.connection_id),
    };
  }

  revokeSession(sessionToken) {
    if (typeof sessionToken !== 'string' || sessionToken.length < 20) return false;
    const now = iso(this.clock());
    const row = this.db.prepare('SELECT id FROM device_sessions WHERE token_hash = ? AND revoked_at IS NULL')
      .get(sha256(sessionToken));
    if (!row) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE device_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, row.id);
      this.db.prepare('UPDATE device_trade_capabilities SET revoked_at = COALESCE(revoked_at, ?) WHERE paired_device_id IN (SELECT id FROM paired_devices WHERE device_session_id = ?) AND revoked_at IS NULL').run(now, row.id);
      this.db.prepare('UPDATE paired_devices SET trade_enabled = 0, revoked_at = COALESCE(revoked_at, ?) WHERE device_session_id = ?').run(now, row.id);
      this.db.prepare("UPDATE trade_capability_challenges SET status = 'EXPIRED', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL WHERE paired_device_id IN (SELECT id FROM paired_devices WHERE device_session_id = ?) AND status IN ('PENDING','APPROVED')").run(row.id);
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  revokeConnection(setupToken) {
    const setup = this.getSetupConnection(setupToken);
    return setup ? this.revokeConnectionById(setup.connectionId) : false;
  }

  revokeConnectionById(connectionId) {
    if (typeof connectionId !== 'string') return false;
    const active = this.db.prepare("SELECT id FROM exchange_connections WHERE id = ? AND status = 'ACTIVE'")
      .get(connectionId);
    if (!active) return false;
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare("UPDATE exchange_connections SET status = 'REVOKED', api_key_ciphertext = '', api_key_nonce = '', api_key_tag = '', api_secret_ciphertext = '', api_secret_nonce = '', api_secret_tag = '' WHERE id = ? AND status = 'ACTIVE'")
        .run(connectionId);
      this.db.prepare('UPDATE device_sessions SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL')
        .run(now, connectionId);
      this.db.prepare('UPDATE device_trade_capabilities SET revoked_at = COALESCE(revoked_at, ?) WHERE connection_id = ? AND revoked_at IS NULL').run(now, connectionId);
      this.db.prepare('UPDATE paired_devices SET trade_enabled = 0, revoked_at = COALESCE(revoked_at, ?) WHERE device_session_id IN (SELECT id FROM device_sessions WHERE connection_id = ?) AND revoked_at IS NULL').run(now, connectionId);
      this.db.prepare('UPDATE trade_capability_challenges SET status = \'EXPIRED\', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL WHERE connection_id = ? AND status IN (\'PENDING\',\'APPROVED\')').run(connectionId);
      this.db.prepare('UPDATE setup_tokens SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL')
        .run(now, connectionId);
      const sessions = this.db.prepare('SELECT id FROM companion_sessions WHERE connection_id = ? AND revoked_at IS NULL')
        .all(connectionId);
      for (const row of sessions) this._revokeCompanionSessionInTransaction(row.id, now);
      this.db.prepare('UPDATE price_alerts SET enabled = 0, updated_at = ? WHERE connection_id = ? AND enabled = 1')
        .run(now, connectionId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return true;
  }
}
