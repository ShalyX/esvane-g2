import { randomUUID } from 'node:crypto';
import { constantTimeHexEqual, pairingCodeHash, randomPairingCode, randomToken, sha256 } from './crypto.js';
import { parseDecimal } from './trade-risk.js';

const iso = (milliseconds = Date.now()) => new Date(milliseconds).toISOString();
const TRADE_SCOPES = ['trade:preview', 'trade:confirm', 'trade:cancel', 'trade:read'];
const TRADE_CAPABILITY_TTL_SECONDS = 12 * 60 * 60;

function validSymbol(value) {
  return typeof value === 'string' && /^[A-Z0-9]{3,20}$/.test(value);
}

function validOrderDraft({ symbol, side, price, quantity }) {
  return validSymbol(symbol) && ['BUY', 'SELL'].includes(side) &&
    Boolean(parseDecimal(price, { positive: true })) &&
    Boolean(parseDecimal(quantity, { positive: true }));
}

function json(row, key, fallback = {}) {
  try { return JSON.parse(row?.[key] || ''); } catch { return fallback; }
}

function normalizeOrderStatus(status) {
  const allowed = new Set(['NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'EXPIRED', 'REJECTED']);
  if (allowed.has(status)) return status;
  if (status === 'PENDING_CANCEL') return 'CANCEL_REQUESTED';
  if (status === 'EXPIRED_IN_MATCH') return 'EXPIRED';
  return null;
}

const TERMINAL_ORDER_STATES = new Set(['FILLED', 'CANCELED', 'EXPIRED', 'REJECTED']);

export class TradeExecutionStore {
  constructor({ db, vault, pairingPepper, clock = () => Date.now() }) {
    this.db = db;
    this.vault = vault;
    this.pairingPepper = pairingPepper;
    this.clock = clock;
  }

  createTradeCapabilityChallenge(session, { ttlSeconds = 300 } = {}) {
    if (!session?.sessionId || !session.ownerUserId || !session.pairedDeviceId ||
        !session.scopes?.includes('session:read')) return null;
    const device = this.db.prepare(`SELECT d.id, d.owner_user_id, d.device_session_id, d.label,
      d.revoked_at, s.connection_id, s.revoked_at AS session_revoked_at, s.expires_at,
      c.status AS connection_status
      FROM paired_devices d JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = d.owner_user_id
      JOIN exchange_connections c ON c.id = s.connection_id AND c.owner_user_id = d.owner_user_id
      WHERE d.id = ? AND d.owner_user_id = ? AND d.device_session_id = ?`)
      .get(session.pairedDeviceId, session.ownerUserId, session.sessionId);
    if (!device || device.revoked_at || device.session_revoked_at ||
        Date.parse(device.expires_at) <= this.clock() || device.connection_status !== 'ACTIVE' ||
        device.connection_id !== session.connectionId) return null;

    const id = randomUUID();
    const pollToken = randomToken();
    const createdAt = iso(this.clock());
    const expiresAt = iso(this.clock() + ttlSeconds * 1000);
    let code = randomPairingCode();
    let codeHash = pairingCodeHash(this.pairingPepper, code);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (!this.db.prepare('SELECT id FROM trade_capability_challenges WHERE code_hash = ?').get(codeHash)) break;
      code = randomPairingCode();
      codeHash = pairingCodeHash(this.pairingPepper, code);
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`UPDATE trade_capability_challenges
        SET status = 'EXPIRED', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL
        WHERE paired_device_id = ? AND status = 'PENDING'`).run(device.id);
      this.db.prepare(`INSERT INTO trade_capability_challenges
        (id, owner_user_id, connection_id, paired_device_id, code_hash, poll_token_hash, status, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`)
        .run(id, device.owner_user_id, device.connection_id, device.id, codeHash, sha256(pollToken), createdAt, expiresAt);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { challengeId: id, pairingCode: code, pollToken, expiresAt, deviceLabel: device.label };
  }

  approveTradeCapability(companionSession, pairingCode, { ttlSeconds = TRADE_CAPABILITY_TTL_SECONDS } = {}) {
    if (!companionSession?.ownerUserId || !companionSession.connectionId ||
        !companionSession.scopes?.includes('companion:settings:write')) {
      return { ok: false, reason: 'COMPANION_SCOPE_REQUIRED' };
    }
    if (typeof pairingCode !== 'string' || !/^\d{8}$/.test(pairingCode)) {
      return { ok: false, reason: 'TRADE_CAPABILITY_CODE_INVALID' };
    }

    const codeHash = pairingCodeHash(this.pairingPepper, pairingCode);
    const challenge = this.db.prepare(`SELECT ch.id, ch.owner_user_id, ch.connection_id, ch.paired_device_id,
      ch.status, ch.expires_at, d.device_session_id, d.label, d.revoked_at,
      s.revoked_at AS session_revoked_at, s.expires_at AS session_expires_at,
      c.status AS connection_status
      FROM trade_capability_challenges ch
      JOIN paired_devices d ON d.id = ch.paired_device_id AND d.owner_user_id = ch.owner_user_id
      JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = ch.owner_user_id AND s.connection_id = ch.connection_id
      JOIN exchange_connections c ON c.id = ch.connection_id AND c.owner_user_id = ch.owner_user_id
      WHERE ch.code_hash = ? AND ch.owner_user_id = ? AND ch.connection_id = ?`)
      .get(codeHash, companionSession.ownerUserId, companionSession.connectionId);
    if (!challenge || challenge.status !== 'PENDING') return { ok: false, reason: 'TRADE_CAPABILITY_CODE_INVALID' };
    if (Date.parse(challenge.expires_at) <= this.clock()) {
      this.db.prepare("UPDATE trade_capability_challenges SET status = 'EXPIRED' WHERE id = ?").run(challenge.id);
      return { ok: false, reason: 'TRADE_CAPABILITY_CODE_EXPIRED' };
    }
    if (challenge.revoked_at || challenge.session_revoked_at ||
        Date.parse(challenge.session_expires_at) <= this.clock() ||
        challenge.connection_status !== 'ACTIVE') {
      return { ok: false, reason: 'G2_DEVICE_UNAVAILABLE' };
    }

    const capabilityId = randomUUID();
    const capabilityToken = randomToken();
    const createdAt = iso(this.clock());
    const expiresAt = iso(this.clock() + ttlSeconds * 1000);
    const deliveryExpiresAt = iso(Math.min(this.clock() + 5 * 60 * 1000, Date.parse(challenge.expires_at)));
    const delivery = this.vault.encrypt(Buffer.from(capabilityToken, 'utf8'),
      'trade-capability-delivery:' + challenge.id + ':' + capabilityId);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const stillPending = this.db.prepare(`SELECT id FROM trade_capability_challenges
        WHERE id = ? AND status = 'PENDING' AND expires_at > ?`).get(challenge.id, createdAt);
      const device = this.db.prepare(`SELECT d.id FROM paired_devices d
        JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = d.owner_user_id
        JOIN exchange_connections c ON c.id = s.connection_id AND c.owner_user_id = d.owner_user_id
        WHERE d.id = ? AND d.owner_user_id = ? AND d.device_session_id = ? AND s.connection_id = ?
          AND d.revoked_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > ? AND c.status = 'ACTIVE'`)
        .get(challenge.paired_device_id, companionSession.ownerUserId, challenge.device_session_id, companionSession.connectionId, createdAt);
      if (!stillPending || !device) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'G2_DEVICE_UNAVAILABLE' };
      }
      this.db.prepare('UPDATE device_trade_capabilities SET revoked_at = COALESCE(revoked_at, ?) WHERE paired_device_id = ? AND revoked_at IS NULL')
        .run(createdAt, challenge.paired_device_id);
      this.db.prepare(`INSERT INTO device_trade_capabilities
        (id, owner_user_id, connection_id, paired_device_id, token_hash, scopes_json, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(capabilityId, companionSession.ownerUserId, companionSession.connectionId,
          challenge.paired_device_id, sha256(capabilityToken), JSON.stringify(TRADE_SCOPES), createdAt, expiresAt);
      this.db.prepare('UPDATE paired_devices SET trade_enabled = 1 WHERE id = ? AND owner_user_id = ?')
        .run(challenge.paired_device_id, companionSession.ownerUserId);
      this.db.prepare(`UPDATE trade_capability_challenges SET status = 'APPROVED', capability_id = ?,
        delivery_ciphertext = ?, delivery_nonce = ?, delivery_tag = ?, delivery_expires_at = ?
        WHERE id = ? AND status = 'PENDING'`)
        .run(capabilityId, delivery.ciphertext, delivery.nonce, delivery.tag, deliveryExpiresAt, challenge.id);
      this._audit({
        ownerUserId: companionSession.ownerUserId,
        connectionId: companionSession.connectionId,
        pairedDeviceId: challenge.paired_device_id,
        eventType: 'TRADE_ACCESS_ENABLED',
        metadata: { capabilityId, expiresAt },
      });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return { ok: true, status: 'APPROVED', deviceLabel: challenge.label, expiresAt };
  }

  pollTradeCapabilityChallenge({ challengeId, pollToken }) {
    if (typeof pollToken !== 'string' || pollToken.length < 20) {
      return { ok: false, reason: 'TRADE_CAPABILITY_CHALLENGE_INVALID' };
    }
    const row = this.db.prepare(`SELECT ch.id, ch.poll_token_hash, ch.status, ch.expires_at,
      ch.capability_id, ch.delivery_ciphertext, ch.delivery_nonce, ch.delivery_tag, ch.delivery_expires_at,
      d.id AS paired_device_id, d.revoked_at AS device_revoked_at, d.trade_enabled,
      s.revoked_at AS session_revoked_at, s.expires_at AS session_expires_at,
      c.status AS connection_status, cap.expires_at AS capability_expires_at, cap.revoked_at AS capability_revoked_at
      FROM trade_capability_challenges ch
      JOIN paired_devices d ON d.id = ch.paired_device_id AND d.owner_user_id = ch.owner_user_id
      JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = ch.owner_user_id AND s.connection_id = ch.connection_id
      JOIN exchange_connections c ON c.id = ch.connection_id AND c.owner_user_id = ch.owner_user_id
      LEFT JOIN device_trade_capabilities cap ON cap.id = ch.capability_id AND cap.owner_user_id = ch.owner_user_id AND cap.connection_id = ch.connection_id
      WHERE ch.id = ?`).get(challengeId);
    if (!row || !constantTimeHexEqual(row.poll_token_hash, sha256(pollToken))) {
      return { ok: false, reason: 'TRADE_CAPABILITY_CHALLENGE_INVALID' };
    }
    if (row.status === 'PENDING' && Date.parse(row.expires_at) <= this.clock()) {
      this.db.prepare("UPDATE trade_capability_challenges SET status = 'EXPIRED' WHERE id = ?").run(challengeId);
      return { ok: true, status: 'EXPIRED' };
    }
    if (row.status === 'PENDING') return { ok: true, status: 'PENDING', expiresAt: row.expires_at };
    if (row.status === 'EXPIRED') return { ok: true, status: 'EXPIRED' };
    if (row.status === 'DELIVERED') return { ok: true, status: 'DELIVERED' };

    const valid = row.delivery_ciphertext && Date.parse(row.delivery_expires_at || '') > this.clock() &&
      row.device_revoked_at == null && row.session_revoked_at == null && row.trade_enabled === 1 &&
      Date.parse(row.session_expires_at) > this.clock() && row.connection_status === 'ACTIVE' &&
      row.capability_revoked_at == null && Date.parse(row.capability_expires_at || '') > this.clock();
    if (!valid) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare("UPDATE trade_capability_challenges SET status = 'EXPIRED', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL WHERE id = ?").run(challengeId);
        if (row.capability_id) {
          this.db.prepare('UPDATE device_trade_capabilities SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(iso(this.clock()), row.capability_id);
        }
        this.db.prepare('UPDATE paired_devices SET trade_enabled = 0 WHERE id = ?').run(row.paired_device_id);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      return { ok: true, status: 'EXPIRED' };
    }

    const tokenBuffer = this.vault.decrypt({
      version: 1,
      ciphertext: row.delivery_ciphertext,
      nonce: row.delivery_nonce,
      tag: row.delivery_tag,
    }, 'trade-capability-delivery:' + row.id + ':' + row.capability_id);
    const capabilityToken = tokenBuffer.toString('utf8');
    tokenBuffer.fill(0);
    return { ok: true, status: 'APPROVED', capabilityToken, expiresAt: row.capability_expires_at };
  }

  acknowledgeTradeCapabilityChallenge({ challengeId, pollToken }) {
    if (typeof pollToken !== 'string' || pollToken.length < 20) return false;
    const row = this.db.prepare('SELECT poll_token_hash, status FROM trade_capability_challenges WHERE id = ?').get(challengeId);
    if (!row || !constantTimeHexEqual(row.poll_token_hash, sha256(pollToken))) return false;
    if (row.status === 'DELIVERED') return true;
    if (row.status !== 'APPROVED') return false;
    const result = this.db.prepare(`UPDATE trade_capability_challenges
      SET status = 'DELIVERED', delivery_ciphertext = NULL, delivery_nonce = NULL, delivery_tag = NULL, delivered_at = ?
      WHERE id = ? AND status = 'APPROVED'`).run(iso(this.clock()), challengeId);
    return Number(result.changes) === 1;
  }

  getTradeCapability(token) {
    if (typeof token !== 'string' || token.length < 32) return null;
    const row = this.db.prepare(`SELECT cap.id, cap.owner_user_id, cap.connection_id, cap.paired_device_id,
      cap.scopes_json, cap.expires_at, cap.revoked_at, d.device_session_id, d.revoked_at AS device_revoked_at,
      d.trade_enabled, s.revoked_at AS session_revoked_at, s.expires_at AS session_expires_at,
      c.status AS connection_status
      FROM device_trade_capabilities cap
      JOIN paired_devices d ON d.id = cap.paired_device_id AND d.owner_user_id = cap.owner_user_id
      JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = cap.owner_user_id AND s.connection_id = cap.connection_id
      JOIN exchange_connections c ON c.id = cap.connection_id AND c.owner_user_id = cap.owner_user_id
      WHERE cap.token_hash = ?`).get(sha256(token));
    if (!row || row.revoked_at || row.device_revoked_at || row.trade_enabled !== 1 || row.session_revoked_at ||
        row.connection_status !== 'ACTIVE' || Date.parse(row.expires_at) <= this.clock() ||
        Date.parse(row.session_expires_at) <= this.clock()) return null;
    this.db.prepare('UPDATE device_trade_capabilities SET last_seen_at = ? WHERE id = ?')
      .run(iso(this.clock()), row.id);
    return {
      capabilityId: row.id,
      ownerUserId: row.owner_user_id,
      connectionId: row.connection_id,
      pairedDeviceId: row.paired_device_id,
      deviceSessionId: row.device_session_id,
      scopes: JSON.parse(row.scopes_json),
      expiresAt: row.expires_at,
    };
  }

  listPairedDevices(companionSession) {
    if (!companionSession?.ownerUserId || !companionSession.connectionId) return [];
    return this.db.prepare(`SELECT d.id, d.label, d.created_at, d.last_seen_at, d.trade_enabled,
      d.revoked_at, s.expires_at AS session_expires_at, s.revoked_at AS session_revoked_at,
      cap.expires_at AS capability_expires_at, cap.revoked_at AS capability_revoked_at
      FROM paired_devices d
      JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = d.owner_user_id
      LEFT JOIN device_trade_capabilities cap ON cap.paired_device_id = d.id AND cap.owner_user_id = d.owner_user_id AND cap.connection_id = s.connection_id AND cap.revoked_at IS NULL
      WHERE d.owner_user_id = ? AND s.connection_id = ?
      ORDER BY d.created_at DESC`).all(companionSession.ownerUserId, companionSession.connectionId)
      .map((row) => ({
        deviceId: row.id,
        label: row.label,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        sessionExpiresAt: row.session_expires_at,
        revoked: Boolean(row.revoked_at || row.session_revoked_at || Date.parse(row.session_expires_at) <= this.clock()),
        tradeEnabled: row.trade_enabled === 1 && !row.capability_revoked_at &&
          Date.parse(row.capability_expires_at || '') > this.clock(),
        tradeAccessExpiresAt: row.capability_expires_at || null,
      }));
  }

  revokeDeviceTradeCapability(companionSession, deviceId) {
    if (!companionSession?.ownerUserId || !companionSession.connectionId ||
        !companionSession.scopes?.includes('companion:settings:write')) return false;
    const device = this.db.prepare('SELECT d.id FROM paired_devices d JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = d.owner_user_id WHERE d.id = ? AND d.owner_user_id = ? AND s.connection_id = ? AND s.owner_user_id = ? AND d.revoked_at IS NULL')
      .get(deviceId, companionSession.ownerUserId, companionSession.connectionId, companionSession.ownerUserId);
    if (!device) return false;
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE device_trade_capabilities SET revoked_at = COALESCE(revoked_at, ?) WHERE paired_device_id = ? AND revoked_at IS NULL')
        .run(now, deviceId);
      this.db.prepare('UPDATE paired_devices SET trade_enabled = 0 WHERE id = ?').run(deviceId);
      this.db.prepare(`UPDATE trade_capability_challenges SET status = 'EXPIRED', delivery_ciphertext = NULL,
        delivery_nonce = NULL, delivery_tag = NULL WHERE paired_device_id = ? AND status IN ('PENDING','APPROVED')`)
        .run(deviceId);
      this._audit({
        ownerUserId: companionSession.ownerUserId,
        connectionId: companionSession.connectionId,
        pairedDeviceId: deviceId,
        eventType: 'TRADE_ACCESS_REVOKED',
        metadata: {},
      });
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getTradeSettings(ownerUserId, connectionId, symbol) {
    if (!validSymbol(symbol)) return null;
    const row = this.db.prepare('SELECT symbol, quote_asset, max_spread_bps, updated_at FROM trade_settings WHERE owner_user_id = ? AND connection_id = ? AND symbol = ?')
      .get(ownerUserId, connectionId, symbol);
    return row ? {
      symbol: row.symbol,
      quoteAsset: row.quote_asset,
      maxSpreadBps: row.max_spread_bps,
      updatedAt: row.updated_at,
    } : null;
  }

  saveTradeSettings(ownerUserId, connectionId, { symbol, quoteAsset, maxSpreadBps }) {
    if (!ownerUserId || !connectionId || !validSymbol(symbol) ||
        typeof quoteAsset !== 'string' || !/^[A-Z0-9]{2,12}$/.test(quoteAsset) ||
        !Number.isInteger(maxSpreadBps) || maxSpreadBps < 1 || maxSpreadBps > 10000) return null;
    const connection = this.db.prepare(`SELECT id FROM exchange_connections
      WHERE id = ? AND owner_user_id = ? AND status = 'ACTIVE'`).get(connectionId, ownerUserId);
    if (!connection) return null;
    const now = iso(this.clock());
    this.db.prepare(`INSERT INTO trade_settings
      (owner_user_id, connection_id, symbol, quote_asset, max_spread_bps, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_user_id, connection_id, symbol) DO UPDATE SET
        quote_asset = excluded.quote_asset, max_spread_bps = excluded.max_spread_bps,
        updated_at = excluded.updated_at`)
      .run(ownerUserId, connectionId, symbol, quoteAsset, maxSpreadBps, now);
    return this.getTradeSettings(ownerUserId, connectionId, symbol);
  }

  _audit({ ownerUserId, connectionId, pairedDeviceId = null, intentId = null, orderId = null, eventType, metadata = {} }) {
    this.db.prepare(`INSERT INTO trade_audit_events
      (id, owner_user_id, connection_id, paired_device_id, intent_id, order_id, event_type, safe_metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), ownerUserId, connectionId, pairedDeviceId, intentId, orderId,
        eventType, JSON.stringify(metadata), iso(this.clock()));
  }

  createTradeIntent(companionSession, draft, options = {}) {
    if (!companionSession?.ownerUserId || !companionSession.connectionId ||
        !companionSession.scopes?.includes('companion:settings:write')) {
      return { ok: false, reason: 'COMPANION_SCOPE_REQUIRED' };
    }
    if (!validOrderDraft(draft)) return { ok: false, reason: 'ORDER_DRAFT_INVALID' };
    const origin = options.origin || 'MANUAL';
    const sourceSignalId = options.sourceSignalId || null;
    if (!['MANUAL', 'TELEGRAM'].includes(origin) || (origin === 'TELEGRAM' && typeof sourceSignalId !== 'string')) {
      return { ok: false, reason: 'ORDER_DRAFT_ORIGIN_INVALID' };
    }
    if (origin === 'TELEGRAM') {
      const signal = this.db.prepare("SELECT s.id FROM telegram_signal_cards s JOIN telegram_sources src ON src.id = s.source_id JOIN telegram_connectors c ON c.id = s.connector_id WHERE s.id = ? AND s.owner_user_id = ? AND s.status = 'READY_FOR_ORDER_DRAFT' AND s.expires_at > ? AND src.enabled = 1 AND src.status = 'ACTIVE' AND src.revoked_at IS NULL AND c.status = 'ACTIVE'").get(sourceSignalId, companionSession.ownerUserId, iso(this.clock()));
      if (!signal) return { ok: false, reason: 'TELEGRAM_SIGNAL_NOT_DRAFTABLE' };
    }
    const connection = this.db.prepare(`SELECT id FROM exchange_connections
      WHERE id = ? AND owner_user_id = ? AND status = 'ACTIVE'`)
      .get(companionSession.connectionId, companionSession.ownerUserId);
    if (!connection) return { ok: false, reason: 'COMPANION_CONNECTION_REVOKED' };
    const existing = this.db.prepare(`SELECT id FROM trade_intents
      WHERE owner_user_id = ? AND connection_id = ? AND status IN ('DRAFT','PREVIEW_READY','AWAITING_G2_CONFIRMATION','SUBMITTING','SUBMISSION_UNKNOWN')
      LIMIT 1`).get(companionSession.ownerUserId, companionSession.connectionId);
    if (existing) return { ok: false, reason: 'TRADE_INTENT_ALREADY_OPEN' };

    const id = randomUUID();
    const now = iso(this.clock());
    this.db.prepare("INSERT INTO trade_intents (id, owner_user_id, connection_id, origin, source_signal_id, symbol, side, order_type, time_in_force, price, quantity, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'LIMIT', 'GTC', ?, ?, 'DRAFT', ?, ?)")
      .run(id, companionSession.ownerUserId, companionSession.connectionId, origin, sourceSignalId,
        draft.symbol, draft.side, draft.price, draft.quantity, now, now);
    this._audit({
      ownerUserId: companionSession.ownerUserId,
      connectionId: companionSession.connectionId,
      eventType: 'TRADE_INTENT_CREATED',
      metadata: { intentId: id, origin, sourceSignalId, symbol: draft.symbol, side: draft.side, orderType: 'LIMIT', timeInForce: 'GTC' },
    });
    return this.getTradeIntentById(companionSession.ownerUserId, companionSession.connectionId, id);
  }


  getCurrentTradeIntentForCompanion(companionSession) {
    if (!companionSession?.ownerUserId || !companionSession.connectionId) return null;
    const row = this.db.prepare(`SELECT id FROM trade_intents
      WHERE owner_user_id = ? AND connection_id = ? AND status IN ('DRAFT','AWAITING_G2_CONFIRMATION')
      ORDER BY created_at DESC LIMIT 1`)
      .get(companionSession.ownerUserId, companionSession.connectionId);
    return row ? this.getTradeIntentById(companionSession.ownerUserId, companionSession.connectionId, row.id) : null;
  }

  updateTradeIntent(companionSession, intentId, draft) {
    if (!companionSession?.ownerUserId || !companionSession.connectionId ||
        !companionSession.scopes?.includes('companion:settings:write')) {
      return { ok: false, reason: 'COMPANION_SCOPE_REQUIRED' };
    }
    if (!validOrderDraft(draft)) return { ok: false, reason: 'ORDER_DRAFT_INVALID' };
    const existing = this.db.prepare(`SELECT id, paired_device_id, status FROM trade_intents
      WHERE id = ? AND owner_user_id = ? AND connection_id = ?
        AND status IN ('DRAFT','AWAITING_G2_CONFIRMATION')`)
      .get(intentId, companionSession.ownerUserId, companionSession.connectionId);
    if (!existing) return { ok: false, reason: 'TRADE_INTENT_NOT_EDITABLE' };
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`UPDATE trade_previews SET status = 'INVALIDATED'
        WHERE intent_id = ? AND status = 'AWAITING_G2_CONFIRMATION'`).run(intentId);
      this.db.prepare(`UPDATE trade_intents SET symbol = ?, side = ?, price = ?, quantity = ?,
        status = 'DRAFT', updated_at = ? WHERE id = ? AND owner_user_id = ?`)
        .run(draft.symbol, draft.side, draft.price, draft.quantity, now, intentId, companionSession.ownerUserId);
      this._audit({
        ownerUserId: companionSession.ownerUserId,
        connectionId: companionSession.connectionId,
        pairedDeviceId: existing.paired_device_id,
        intentId,
        eventType: 'TRADE_INTENT_EDITED',
        metadata: { symbol: draft.symbol, side: draft.side, previewInvalidated: true },
      });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.getTradeIntentById(companionSession.ownerUserId, companionSession.connectionId, intentId);
  }

  getTradeIntentById(ownerUserId, connectionId, intentId) {
    const row = this.db.prepare(`SELECT id, paired_device_id, origin, source_signal_id, symbol, side, order_type,
      time_in_force, price, quantity, status, created_at, updated_at
      FROM trade_intents WHERE id = ? AND owner_user_id = ? AND connection_id = ?`)
      .get(intentId, ownerUserId, connectionId);
    if (!row) return null;
    const source = row.source_signal_id && this.db.prepare(`SELECT src.display_name, src.connector_type
      FROM telegram_signal_cards s JOIN telegram_sources src ON src.id = s.source_id
      JOIN telegram_connectors c ON c.id = s.connector_id
      WHERE s.id = ? AND s.owner_user_id = ? AND src.enabled = 1 AND src.status = 'ACTIVE'
        AND src.revoked_at IS NULL AND c.status = 'ACTIVE' AND s.expires_at > ?
        AND s.status IN ('NEW','NEEDS_REVIEW','READY_FOR_ORDER_DRAFT')`)
      .get(row.source_signal_id, ownerUserId, iso(this.clock()));
    return {
      intentId: row.id,
      pairedDeviceId: row.paired_device_id,
      origin: row.origin,
      sourceSignalId: row.source_signal_id,
      source: source ? { name: source.display_name, connector: source.connector_type } : null,
      symbol: row.symbol,
      side: row.side,
      orderType: row.order_type,
      timeInForce: row.time_in_force,
      price: row.price,
      quantity: row.quantity,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getCurrentTradeIntent(capability) {
    if (!capability?.ownerUserId || !capability.pairedDeviceId) return null;
    const row = this.db.prepare(`SELECT id, paired_device_id FROM trade_intents
      WHERE owner_user_id = ? AND connection_id = ? AND status IN ('DRAFT','PREVIEW_READY','AWAITING_G2_CONFIRMATION')
        AND (paired_device_id IS NULL OR paired_device_id = ?)
      ORDER BY created_at DESC LIMIT 1`)
      .get(capability.ownerUserId, capability.connectionId, capability.pairedDeviceId);
    if (!row) return null;
    if (!row.paired_device_id) {
      this.db.prepare('UPDATE trade_intents SET paired_device_id = ?, updated_at = ? WHERE id = ? AND paired_device_id IS NULL')
        .run(capability.pairedDeviceId, iso(this.clock()), row.id);
    }
    return this.getTradeIntentById(capability.ownerUserId, capability.connectionId, row.id);
  }

  createTradePreview(capability, intentId, {
    canonicalOrder,
    marketSnapshot,
    accountSnapshot,
    exchangeInfoHash,
    riskSnapshot,
    ttlSeconds = 30,
  }) {
    if (!capability?.ownerUserId || !capability.pairedDeviceId ||
        !capability.scopes?.includes('trade:preview')) return { ok: false, reason: 'TRADE_SCOPE_REQUIRED' };
    const intent = this.db.prepare(`SELECT * FROM trade_intents
      WHERE id = ? AND owner_user_id = ? AND connection_id = ? AND status IN ('DRAFT','AWAITING_G2_CONFIRMATION')
        AND (paired_device_id IS NULL OR paired_device_id = ?)`)
      .get(intentId, capability.ownerUserId, capability.connectionId, capability.pairedDeviceId);
    if (!intent) return { ok: false, reason: 'TRADE_INTENT_NOT_FOUND_OR_NOT_DRAFT' };
    if (!canonicalOrder || canonicalOrder.symbol !== intent.symbol || canonicalOrder.side !== intent.side ||
        canonicalOrder.price !== intent.price || canonicalOrder.quantity !== intent.quantity ||
        canonicalOrder.orderType !== 'LIMIT' || canonicalOrder.timeInForce !== 'GTC') {
      return { ok: false, reason: 'CANONICAL_ORDER_MISMATCH' };
    }

    const now = this.clock();
    const createdAt = iso(now);
    const expiresAt = iso(now + ttlSeconds * 1000);
    const previewId = randomUUID();
    const confirmationToken = randomToken();
    const canonicalJson = JSON.stringify({
      symbol: canonicalOrder.symbol,
      side: canonicalOrder.side,
      orderType: 'LIMIT',
      timeInForce: 'GTC',
      price: canonicalOrder.price,
      quantity: canonicalOrder.quantity,
    });
    const canonicalHash = sha256(canonicalJson);
    const version = this.db.prepare('SELECT COUNT(*) AS count FROM trade_previews WHERE intent_id = ?').get(intentId).count + 1;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`UPDATE trade_previews SET status = 'INVALIDATED'
        WHERE intent_id = ? AND status = 'AWAITING_G2_CONFIRMATION'`).run(intentId);
      this.db.prepare(`INSERT INTO trade_previews
        (id, intent_id, owner_user_id, connection_id, paired_device_id, device_session_id,
         preview_version, canonical_order_json, canonical_order_hash, market_snapshot_json,
         account_snapshot_json, exchange_info_hash, risk_snapshot_json, confirmation_nonce_hash,
         status, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING_G2_CONFIRMATION', ?, ?)`)
        .run(previewId, intentId, capability.ownerUserId, capability.connectionId,
          capability.pairedDeviceId, capability.deviceSessionId, version, canonicalJson, canonicalHash,
          JSON.stringify(marketSnapshot), JSON.stringify(accountSnapshot), exchangeInfoHash,
          JSON.stringify(riskSnapshot), sha256(confirmationToken), createdAt, expiresAt);
      this.db.prepare(`UPDATE trade_intents SET paired_device_id = ?, status = 'AWAITING_G2_CONFIRMATION', updated_at = ?
        WHERE id = ? AND owner_user_id = ?`)
        .run(capability.pairedDeviceId, createdAt, intentId, capability.ownerUserId);
      this._audit({
        ownerUserId: capability.ownerUserId,
        connectionId: capability.connectionId,
        pairedDeviceId: capability.pairedDeviceId,
        intentId,
        eventType: 'TRADE_PREVIEW_CREATED',
        metadata: { previewId, canonicalOrderHash: canonicalHash, expiresAt },
      });
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return {
      ok: true,
      previewId,
      confirmationToken,
      expiresAt,
      canonicalOrder: JSON.parse(canonicalJson),
      marketSnapshot,
      riskSnapshot,
    };
  }

  getTradePreview(capability, previewId) {
    if (!capability?.ownerUserId || !capability?.pairedDeviceId ||
        !capability.scopes?.includes('trade:read')) return null;
    const row = this.db.prepare(`SELECT id, intent_id, canonical_order_json, canonical_order_hash,
      market_snapshot_json, account_snapshot_json, exchange_info_hash, risk_snapshot_json,
      status, created_at, expires_at
      FROM trade_previews
      WHERE id = ? AND owner_user_id = ? AND connection_id = ? AND paired_device_id = ?`)
      .get(previewId, capability.ownerUserId, capability.connectionId, capability.pairedDeviceId);
    if (!row) return null;
    return {
      previewId: row.id,
      intentId: row.intent_id,
      canonicalOrder: json(row, 'canonical_order_json', null),
      canonicalOrderHash: row.canonical_order_hash,
      marketSnapshot: json(row, 'market_snapshot_json', null),
      accountSnapshot: json(row, 'account_snapshot_json', null),
      exchangeInfoHash: row.exchange_info_hash,
      riskSnapshot: json(row, 'risk_snapshot_json', null),
      status: row.status,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  getIdempotentOrder(capability, previewId, idempotencyKey) {
    if (!capability?.ownerUserId || !capability.pairedDeviceId ||
        typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) return null;
    const row = this.db.prepare('SELECT * FROM exchange_orders WHERE owner_user_id = ? AND connection_id = ? AND paired_device_id = ? AND idempotency_key = ?')
      .get(capability.ownerUserId, capability.connectionId, capability.pairedDeviceId, idempotencyKey);
    if (!row) return null;
    if (row.preview_id !== previewId) return { ok: false, reason: 'IDEMPOTENCY_KEY_REUSED' };
    return { ok: true, duplicate: true, order: this._mapOrder(row) };
  }

  invalidateTradePreview(capability, previewId, reason) {
    if (!capability?.ownerUserId || !capability.pairedDeviceId) return false;
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(`UPDATE trade_previews SET status = 'INVALIDATED'
        WHERE id = ? AND owner_user_id = ? AND connection_id = ? AND paired_device_id = ?
          AND device_session_id = ? AND status = 'AWAITING_G2_CONFIRMATION'
        RETURNING intent_id`).get(previewId, capability.ownerUserId, capability.connectionId,
        capability.pairedDeviceId, capability.deviceSessionId);
      if (!row) {
        this.db.exec('ROLLBACK');
        return false;
      }
      this.db.prepare(`UPDATE trade_intents SET status = 'DRAFT', updated_at = ?
        WHERE id = ? AND owner_user_id = ? AND status = 'AWAITING_G2_CONFIRMATION'`)
        .run(now, row.intent_id, capability.ownerUserId);
      this._audit({
        ownerUserId: capability.ownerUserId,
        connectionId: capability.connectionId,
        pairedDeviceId: capability.pairedDeviceId,
        intentId: row.intent_id,
        eventType: 'TRADE_PREVIEW_INVALIDATED',
        metadata: { previewId, reason: String(reason || 'UNSPECIFIED').slice(0, 80) },
      });
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  beginOrderSubmission(capability, { previewId, confirmationToken, idempotencyKey }) {
    if (!capability?.ownerUserId || !capability.pairedDeviceId ||
        !capability.scopes?.includes('trade:confirm')) return { ok: false, reason: 'TRADE_SCOPE_REQUIRED' };
    if (typeof confirmationToken !== 'string' || confirmationToken.length < 32 ||
        typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      return { ok: false, reason: 'ORDER_CONFIRMATION_INVALID' };
    }

    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT * FROM exchange_orders WHERE owner_user_id = ? AND idempotency_key = ?')
        .get(capability.ownerUserId, idempotencyKey);
      if (existing) {
        if (existing.preview_id !== previewId) {
          this.db.exec('ROLLBACK');
          return { ok: false, reason: 'IDEMPOTENCY_KEY_REUSED' };
        }
        this.db.exec('COMMIT');
        return { ok: true, duplicate: true, order: this._mapOrder(existing) };
      }

      const preview = this.db.prepare(`SELECT p.*, i.symbol, i.side, i.price, i.quantity, i.status AS intent_status
        FROM trade_previews p JOIN trade_intents i ON i.id = p.intent_id
        WHERE p.id = ? AND p.owner_user_id = ? AND p.connection_id = ?
          AND p.paired_device_id = ? AND p.device_session_id = ?`)
        .get(previewId, capability.ownerUserId, capability.connectionId,
          capability.pairedDeviceId, capability.deviceSessionId);
      if (!preview) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'TRADE_PREVIEW_NOT_FOUND' };
      }
      if (preview.status !== 'AWAITING_G2_CONFIRMATION' || preview.intent_status !== 'AWAITING_G2_CONFIRMATION') {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'TRADE_PREVIEW_ALREADY_USED' };
      }
      if (Date.parse(preview.expires_at) <= this.clock()) {
        this.db.prepare("UPDATE trade_previews SET status = 'EXPIRED' WHERE id = ?").run(previewId);
        this.db.prepare("UPDATE trade_intents SET status = 'DRAFT', updated_at = ? WHERE id = ?").run(now, preview.intent_id);
        this.db.exec('COMMIT');
        return { ok: false, reason: 'TRADE_PREVIEW_EXPIRED' };
      }
      if (!constantTimeHexEqual(preview.confirmation_nonce_hash, sha256(confirmationToken))) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'TRADE_CONFIRMATION_TOKEN_INVALID' };
      }

      const capabilityActive = this.db.prepare(`SELECT cap.id FROM device_trade_capabilities cap
        JOIN paired_devices d ON d.id = cap.paired_device_id AND d.owner_user_id = cap.owner_user_id
        JOIN device_sessions s ON s.id = d.device_session_id AND s.owner_user_id = cap.owner_user_id AND s.connection_id = cap.connection_id
        JOIN exchange_connections c ON c.id = cap.connection_id AND c.owner_user_id = cap.owner_user_id
        WHERE cap.id = ? AND cap.owner_user_id = ? AND cap.revoked_at IS NULL
          AND cap.expires_at > ? AND d.trade_enabled = 1 AND d.revoked_at IS NULL
          AND s.revoked_at IS NULL AND s.expires_at > ? AND c.status = 'ACTIVE'`)
        .get(capability.capabilityId, capability.ownerUserId, now, now);
      if (!capabilityActive) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'TRADE_CAPABILITY_REVOKED' };
      }

      const order = json(preview, 'canonical_order_json', null);
      if (!order || order.symbol !== preview.symbol || order.side !== preview.side ||
          order.price !== preview.price || order.quantity !== preview.quantity ||
          sha256(JSON.stringify(order)) !== preview.canonical_order_hash) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'TRADE_PREVIEW_INTEGRITY_FAILED' };
      }

      const orderId = randomUUID();
      const clientOrderId = 'ESV' + randomUUID().replace(/-/g, '');
      this.db.prepare(`INSERT INTO exchange_orders
        (id, owner_user_id, connection_id, paired_device_id, intent_id, preview_id, client_order_id,
         idempotency_key, symbol, side, order_type, price, original_quantity, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LIMIT', ?, ?, 'SUBMITTING', ?, ?)`)
        .run(orderId, capability.ownerUserId, capability.connectionId, capability.pairedDeviceId,
          preview.intent_id, previewId, clientOrderId, idempotencyKey, order.symbol, order.side,
          order.price, order.quantity, now, now);
      this.db.prepare("UPDATE trade_previews SET status = 'CONSUMED', confirmed_at = ?, consumed_at = ? WHERE id = ?")
        .run(now, now, previewId);
      this.db.prepare("UPDATE trade_intents SET status = 'SUBMITTING', updated_at = ? WHERE id = ?")
        .run(now, preview.intent_id);
      this._audit({
        ownerUserId: capability.ownerUserId,
        connectionId: capability.connectionId,
        pairedDeviceId: capability.pairedDeviceId,
        intentId: preview.intent_id,
        orderId,
        eventType: 'G2_ORDER_CONFIRMATION_ACCEPTED',
        metadata: { previewId, clientOrderId, canonicalOrderHash: preview.canonical_order_hash },
      });
      const created = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
      this.db.exec('COMMIT');
      return { ok: true, duplicate: false, order: this._mapOrder(created) };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  _mapOrder(row) {
    return {
      orderId: row.id,
      intentId: row.intent_id,
      previewId: row.preview_id,
      clientOrderId: row.client_order_id,
      providerOrderId: row.provider_order_id,
      symbol: row.symbol,
      side: row.side,
      orderType: row.order_type,
      price: row.price,
      originalQuantity: row.original_quantity,
      executedQuantity: row.executed_quantity,
      cumulativeQuote: row.cumulative_quote,
      providerStatus: row.provider_status,
      status: row.status,
      lastReconciledAt: row.last_reconciled_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  markOrderUnknown(orderId, reason = 'PROVIDER_OUTCOME_UNKNOWN') {
    const row = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
    if (!row) return null;
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare("UPDATE exchange_orders SET status = 'SUBMISSION_UNKNOWN', updated_at = ? WHERE id = ? AND status = 'SUBMITTING'")
        .run(now, orderId);
      this.db.prepare("UPDATE trade_intents SET status = 'SUBMISSION_UNKNOWN', updated_at = ? WHERE id = ?")
        .run(now, row.intent_id);
      this._audit({
        ownerUserId: row.owner_user_id,
        connectionId: row.connection_id,
        pairedDeviceId: row.paired_device_id,
        intentId: row.intent_id,
        orderId,
        eventType: 'ORDER_SUBMISSION_UNKNOWN',
        metadata: { reason: String(reason).slice(0, 80), clientOrderId: row.client_order_id },
      });
      const updated = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
      this.db.exec('COMMIT');
      return this._mapOrder(updated);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  markOrderRejected(orderId, reason = 'PROVIDER_REJECTED') {
    const row = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
    if (!row) return null;
    const now = iso(this.clock());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare("UPDATE exchange_orders SET status = 'REJECTED', provider_status = 'REJECTED', updated_at = ? WHERE id = ? AND status = 'SUBMITTING'")
        .run(now, orderId);
      this.db.prepare("UPDATE trade_intents SET status = 'REJECTED', updated_at = ? WHERE id = ?")
        .run(now, row.intent_id);
      this._audit({
        ownerUserId: row.owner_user_id,
        connectionId: row.connection_id,
        pairedDeviceId: row.paired_device_id,
        intentId: row.intent_id,
        orderId,
        eventType: 'ORDER_REJECTED',
        metadata: { reason: String(reason).slice(0, 80) },
      });
      const updated = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
      this.db.exec('COMMIT');
      return this._mapOrder(updated);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  updateOrderFromProvider(orderId, providerOrder, { resolveRejectedCancel = false } = {}) {
    const status = normalizeOrderStatus(providerOrder?.status);
    const providerOrderId = String(providerOrder?.orderId ?? '');
    if (!status || !/^[1-9]\d{0,18}$/.test(providerOrderId) ||
        (typeof providerOrder.orderId === 'number' && !Number.isSafeInteger(providerOrder.orderId))) return null;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
      if (!row || (row.provider_order_id && row.provider_order_id !== providerOrderId) ||
          (providerOrder.symbol && providerOrder.symbol !== row.symbol)) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const cancelPending = ['CANCEL_REQUESTED', 'CANCEL_UNKNOWN'].includes(row.status);
      if ((TERMINAL_ORDER_STATES.has(row.status) && row.status !== status) ||
          (cancelPending && !TERMINAL_ORDER_STATES.has(status) && !resolveRejectedCancel) ||
          (row.status === 'PARTIALLY_FILLED' && status === 'NEW')) {
        this.db.exec('COMMIT');
        return this._mapOrder(row);
      }
      const executed = typeof providerOrder.executedQty === 'string' ? providerOrder.executedQty : row.executed_quantity;
      const cumulative = typeof providerOrder.cummulativeQuoteQty === 'string'
        ? providerOrder.cummulativeQuoteQty : row.cumulative_quote;
      const now = iso(this.clock());
      this.db.prepare(`UPDATE exchange_orders SET provider_order_id = ?, executed_quantity = ?,
        cumulative_quote = ?, provider_status = ?, status = ?, last_reconciled_at = ?, updated_at = ?
        WHERE id = ?`)
        .run(providerOrderId, executed, cumulative, String(providerOrder.status || status), status, now, now, orderId);
      this.db.prepare('UPDATE trade_intents SET status = ?, updated_at = ? WHERE id = ?')
        .run(status, now, row.intent_id);
      this._audit({
        ownerUserId: row.owner_user_id,
        connectionId: row.connection_id,
        pairedDeviceId: row.paired_device_id,
        intentId: row.intent_id,
        orderId,
        eventType: 'ORDER_PROVIDER_RECONCILED',
        metadata: { status, providerOrderId },
      });
      const updated = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
      this.db.exec('COMMIT');
      return this._mapOrder(updated);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  markCancelRequested(orderId) {
    const row = this.db.prepare(`UPDATE exchange_orders SET status = 'CANCEL_REQUESTED', updated_at = ?
      WHERE id = ? AND status IN ('NEW','PARTIALLY_FILLED','ACCEPTED') RETURNING *`)
      .get(iso(this.clock()), orderId);
    return row ? this._mapOrder(row) : null;
  }

  markCancelUnknown(orderId, reason = 'CANCEL_OUTCOME_UNKNOWN') {
    const row = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId);
    if (!row) return null;
    const now = iso(this.clock());
    this.db.prepare("UPDATE exchange_orders SET status = 'CANCEL_UNKNOWN', updated_at = ? WHERE id = ? AND status IN ('CANCEL_REQUESTED','CANCEL_UNKNOWN')")
      .run(now, orderId);
    this._audit({
      ownerUserId: row.owner_user_id,
      connectionId: row.connection_id,
      pairedDeviceId: row.paired_device_id,
      intentId: row.intent_id,
      orderId,
      eventType: 'ORDER_CANCEL_UNKNOWN',
      metadata: { reason: String(reason).slice(0, 80) },
    });
    return this._mapOrder(this.db.prepare('SELECT * FROM exchange_orders WHERE id = ?').get(orderId));
  }

  getOwnedOrder(capability, orderId) {
    if (!capability?.ownerUserId || !capability.pairedDeviceId ||
        !capability.scopes?.includes('trade:read')) return null;
    const row = this.db.prepare('SELECT * FROM exchange_orders WHERE id = ? AND owner_user_id = ? AND connection_id = ? AND paired_device_id = ?')
      .get(orderId, capability.ownerUserId, capability.connectionId, capability.pairedDeviceId);
    return row ? this._mapOrder(row) : null;
  }

  listOrders(capability, limit = 20) {
    if (!capability?.ownerUserId || !capability.pairedDeviceId ||
        !capability.scopes?.includes('trade:read')) return [];
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(50, limit)) : 20;
    return this.db.prepare(`SELECT * FROM exchange_orders
      WHERE owner_user_id = ? AND connection_id = ? AND paired_device_id = ?
      ORDER BY created_at DESC LIMIT ?`)
      .all(capability.ownerUserId, capability.connectionId, capability.pairedDeviceId, safeLimit)
      .map((row) => this._mapOrder(row));
  }
}
