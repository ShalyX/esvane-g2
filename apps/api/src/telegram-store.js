import { randomBytes, randomUUID } from 'node:crypto';
import { sha256 } from './crypto.js';

const iso = (milliseconds = Date.now()) => new Date(milliseconds).toISOString();
const SIGNAL_TTL_MS = 24 * 60 * 60 * 1000;

function sourceFromRow(row) {
  if (!row) return null;
  return {
    sourceId: row.id, ownerUserId: row.owner_user_id, connectorId: row.connector_id,
    connectorType: row.connector_type, providerChatId: row.provider_chat_id,
    chatType: row.chat_type, displayName: row.display_name, username: row.username,
    enabled: row.enabled === 1, visibilityStatus: row.visibility_status, status: row.status,
    lastUpdateAt: row.last_update_at, createdAt: row.created_at, revokedAt: row.revoked_at,
  };
}

function signalFromRow(row) {
  if (!row) return null;
  return {
    signalId: row.id, sourceId: row.source_id, connectorType: row.connector_type,
    sourceName: row.display_name || 'Telegram source', sourceUsername: row.username || null,
    chatType: row.chat_type, messageTimestamp: row.message_timestamp, editTimestamp: row.edit_timestamp,
    nativeSourceLink: row.native_source_link, excerpt: row.excerpt, symbol: row.symbol,
    side: row.side, entryPrice: row.entry_price, stopPrice: row.stop_price,
    targets: JSON.parse(row.targets_json || '[]'), timeframe: row.timeframe,
    statedLeverage: row.stated_leverage, parserVersion: row.parser_version,
    ruleIds: JSON.parse(row.rule_ids_json || '[]'), status: row.status,
    reviewReason: row.review_reason, isSponsored: row.is_sponsored === 1,
    createdAt: row.created_at, updatedAt: row.updated_at, expiresAt: row.expires_at,
  };
}

export class TelegramStore {
  constructor({ db, vault, clock = () => Date.now() }) {
    this.db = db;
    this.vault = vault;
    this.clock = clock;
  }

  _ensureConnector(ownerUserId, connectorType, status = 'UNLINKED') {
    const existing = this.db.prepare('SELECT * FROM telegram_connectors WHERE owner_user_id = ? AND connector_type = ?')
      .get(ownerUserId, connectorType);
    if (existing) return existing;
    const id = randomUUID();
    const now = iso(this.clock());
    this.db.prepare('INSERT INTO telegram_connectors (id, owner_user_id, connector_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, ownerUserId, connectorType, status, now, now);
    return this.db.prepare('SELECT * FROM telegram_connectors WHERE id = ?').get(id);
  }

  getConnector(ownerUserId, connectorType) {
    const row = this.db.prepare('SELECT * FROM telegram_connectors WHERE owner_user_id = ? AND connector_type = ?')
      .get(ownerUserId, connectorType);
    return row ? {
      connectorId: row.id, connectorType: row.connector_type, status: row.status,
      telegramAccountId: row.telegram_account_id, telegramUsername: row.telegram_username,
      lastUpdateAt: row.last_update_at, lastSuccessAt: row.last_success_at,
      lastErrorCode: row.last_error_code, createdAt: row.created_at, updatedAt: row.updated_at,
    } : null;
  }

  getBotIdentity(ownerUserId) {
    const row = this.db.prepare('SELECT telegram_user_id, username, first_name, linked_at FROM telegram_bot_identities WHERE owner_user_id = ?')
      .get(ownerUserId);
    return row ? {
      telegramUserId: row.telegram_user_id, username: row.username,
      firstName: row.first_name, linkedAt: row.linked_at,
    } : null;
  }

  createBotLinkChallenge(ownerUserId, ttlSeconds = 600) {
    this._ensureConnector(ownerUserId, 'BOT_API', 'UNLINKED');
    const challengeId = randomUUID();
    const code = randomBytes(6).toString('hex').toUpperCase();
    const now = this.clock();
    const createdAt = iso(now);
    const expiresAt = iso(now + ttlSeconds * 1000);
    this.db.prepare('INSERT INTO telegram_bot_link_challenges (id, owner_user_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(challengeId, ownerUserId, sha256(code), createdAt, expiresAt);
    this.db.prepare('DELETE FROM telegram_bot_link_challenges WHERE used_at IS NOT NULL OR expires_at <= ?')
      .run(createdAt);
    return { challengeId, code, expiresAt };
  }

  consumeBotLinkChallenge({ code, telegramUserId, username = null, firstName = null }) {
    if (typeof code !== 'string' || !/^[A-F0-9]{12}$/.test(code) ||
        (typeof telegramUserId !== 'string' && typeof telegramUserId !== 'number')) {
      return { ok: false, reason: 'BOT_LINK_CHALLENGE_INVALID' };
    }
    const now = iso(this.clock());
    const telegramId = String(telegramUserId);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const challenge = this.db.prepare('SELECT id, owner_user_id FROM telegram_bot_link_challenges WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?')
        .get(sha256(code), now);
      if (!challenge) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'BOT_LINK_CHALLENGE_INVALID_OR_EXPIRED' };
      }
      const ownerIdentity = this.db.prepare('SELECT telegram_user_id FROM telegram_bot_identities WHERE owner_user_id = ?')
        .get(challenge.owner_user_id);
      if (ownerIdentity && ownerIdentity.telegram_user_id !== telegramId) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'BOT_IDENTITY_ALREADY_LINKED' };
      }
      const otherOwner = this.db.prepare('SELECT owner_user_id FROM telegram_bot_identities WHERE telegram_user_id = ?')
        .get(telegramId);
      if (otherOwner && otherOwner.owner_user_id !== challenge.owner_user_id) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'BOT_TELEGRAM_IDENTITY_IN_USE' };
      }
      this.db.prepare('INSERT INTO telegram_bot_identities (owner_user_id, telegram_user_id, username, first_name, linked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_user_id) DO UPDATE SET telegram_user_id = excluded.telegram_user_id, username = excluded.username, first_name = excluded.first_name, linked_at = excluded.linked_at')
        .run(challenge.owner_user_id, telegramId,
          typeof username === 'string' ? username.slice(0, 64) : null,
          typeof firstName === 'string' ? firstName.slice(0, 128) : null, now);
      this.db.prepare('UPDATE telegram_bot_link_challenges SET used_at = ? WHERE id = ?')
        .run(now, challenge.id);
      const connector = this._ensureConnector(challenge.owner_user_id, 'BOT_API', 'ACTIVE');
      this.db.prepare("UPDATE telegram_connectors SET status = 'ACTIVE', last_error_code = NULL, revoked_at = NULL, updated_at = ? WHERE id = ?")
        .run(now, connector.id);
      this.db.exec('COMMIT');
      return { ok: true, ownerUserId: challenge.owner_user_id };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  ensureBotPrivateInbox({ telegramUserId, username = null, firstName = null }) {
    const telegramId = String(telegramUserId);
    const identity = this.db.prepare('SELECT owner_user_id FROM telegram_bot_identities WHERE telegram_user_id = ?')
      .get(telegramId);
    if (!identity) return null;
    const ownerUserId = identity.owner_user_id;
    const connector = this._ensureConnector(ownerUserId, 'BOT_API', 'ACTIVE');
    const existing = this.db.prepare('SELECT * FROM telegram_sources WHERE owner_user_id = ? AND connector_id = ? AND provider_chat_id = ?')
      .get(ownerUserId, connector.id, telegramId);
    if (existing) return sourceFromRow(existing);
    const now = iso(this.clock());
    const id = randomUUID();
    const label = typeof firstName === 'string' && firstName.trim()
      ? firstName.trim().slice(0, 96) + ' - private inbox'
      : 'Telegram private inbox';
    this.db.prepare("INSERT INTO telegram_sources (id, owner_user_id, connector_id, connector_type, provider_chat_id, chat_type, display_name, username, enabled, visibility_status, status, added_by_telegram_user_id, created_at, updated_at) VALUES (?, ?, ?, 'BOT_API', ?, 'unknown', ?, ?, 1, 'FULL', 'ACTIVE', ?, ?, ?)")
      .run(id, ownerUserId, connector.id, telegramId, label,
        typeof username === 'string' ? username.slice(0, 64) : null,
        telegramId, now, now);
    return sourceFromRow(this.db.prepare('SELECT * FROM telegram_sources WHERE id = ?').get(id));
  }

  upsertBotDiscoveredSource({ telegramUserId, chatId, chatType, title, username = null,
    botMembershipStatus, canReadAllGroupMessages = false }) {
    const identity = this.db.prepare('SELECT owner_user_id FROM telegram_bot_identities WHERE telegram_user_id = ?')
      .get(String(telegramUserId));
    if (!identity) return null;
    const ownerUserId = identity.owner_user_id;
    const connector = this._ensureConnector(ownerUserId, 'BOT_API', 'ACTIVE');
    const now = iso(this.clock());
    const isMember = ['member', 'administrator', 'creator'].includes(String(botMembershipStatus));
    const type = ['channel', 'supergroup', 'group'].includes(chatType) ? chatType : 'unknown';
    const visibility = !isMember ? 'DISCONNECTED' :
      (type === 'group' || type === 'supergroup') && !canReadAllGroupMessages &&
        botMembershipStatus !== 'administrator' ? 'PARTIAL' : 'FULL';
    const existing = this.db.prepare('SELECT id, enabled, status FROM telegram_sources WHERE owner_user_id = ? AND connector_id = ? AND provider_chat_id = ?')
      .get(ownerUserId, connector.id, String(chatId));
    if (existing) {
      const enabled = isMember && existing.enabled === 1 && existing.status !== 'REVOKED';
      const status = !isMember ? 'DISCONNECTED' : enabled ? 'ACTIVE' :
        existing.status === 'REVOKED' ? 'DISCOVERED' : existing.status === 'PAUSED' ? 'PAUSED' : 'DISCOVERED';
      this.db.prepare('UPDATE telegram_sources SET display_name = ?, username = ?, chat_type = ?, enabled = ?, visibility_status = ?, status = ?, updated_at = ?, revoked_at = CASE WHEN ? = 1 THEN NULL ELSE revoked_at END WHERE id = ?')
        .run(String(title || 'Telegram chat').slice(0, 160),
          typeof username === 'string' ? username.slice(0, 64) : null,
          type, enabled ? 1 : 0, visibility, status, now, isMember ? 1 : 0, existing.id);
      if (!isMember) this._clearSignalsForSource(existing.id, 'EXPIRED', now);
      return sourceFromRow(this.db.prepare('SELECT * FROM telegram_sources WHERE id = ?').get(existing.id));
    }
    const id = randomUUID();
    this.db.prepare("INSERT INTO telegram_sources (id, owner_user_id, connector_id, connector_type, provider_chat_id, chat_type, display_name, username, enabled, visibility_status, status, added_by_telegram_user_id, created_at, updated_at) VALUES (?, ?, ?, 'BOT_API', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)")
      .run(id, ownerUserId, connector.id, String(chatId), type,
        String(title || 'Telegram chat').slice(0, 160),
        typeof username === 'string' ? username.slice(0, 64) : null,
        visibility, isMember ? 'DISCOVERED' : 'DISCONNECTED', String(telegramUserId), now, now);
    return sourceFromRow(this.db.prepare('SELECT * FROM telegram_sources WHERE id = ?').get(id));
  }

  upsertMtprotoSource(ownerUserId, { chatId, chatType, title, username = null, enabled = false }) {
    if (typeof chatId !== 'string' || !/^-?\d{1,32}$/.test(chatId)) return null;
    const connector = this._ensureConnector(ownerUserId, 'MTPROTO', 'ACTIVE');
    const now = iso(this.clock());
    const existing = this.db.prepare('SELECT id FROM telegram_sources WHERE owner_user_id = ? AND connector_id = ? AND provider_chat_id = ?')
      .get(ownerUserId, connector.id, chatId);
    const type = ['channel', 'supergroup', 'group'].includes(chatType) ? chatType : 'unknown';
    const status = enabled ? 'ACTIVE' : 'DISCOVERED';
    if (existing) {
      this.db.prepare("UPDATE telegram_sources SET display_name = ?, username = ?, chat_type = ?, enabled = ?, visibility_status = 'FULL', status = ?, updated_at = ?, revoked_at = NULL WHERE id = ?")
        .run(String(title || 'Telegram chat').slice(0, 160),
          typeof username === 'string' ? username.slice(0, 64) : null,
          type, enabled ? 1 : 0, status, now, existing.id);
      return sourceFromRow(this.db.prepare('SELECT * FROM telegram_sources WHERE id = ?').get(existing.id));
    }
    const id = randomUUID();
    this.db.prepare("INSERT INTO telegram_sources (id, owner_user_id, connector_id, connector_type, provider_chat_id, chat_type, display_name, username, enabled, visibility_status, status, created_at, updated_at) VALUES (?, ?, ?, 'MTPROTO', ?, ?, ?, ?, ?, 'FULL', ?, ?, ?)")
      .run(id, ownerUserId, connector.id, chatId, type,
        String(title || 'Telegram chat').slice(0, 160),
        typeof username === 'string' ? username.slice(0, 64) : null,
        enabled ? 1 : 0, status, now, now);
    return sourceFromRow(this.db.prepare('SELECT * FROM telegram_sources WHERE id = ?').get(id));
  }

  setSourceEnabled(ownerUserId, sourceId, enabled) {
    if (typeof enabled !== 'boolean') return null;
    const row = this.db.prepare('SELECT * FROM telegram_sources WHERE id = ? AND owner_user_id = ? AND revoked_at IS NULL')
      .get(sourceId, ownerUserId);
    if (!row || row.status === 'DISCONNECTED' || row.visibility_status === 'DISCONNECTED') return null;
    const now = iso(this.clock());
    const status = enabled ? 'ACTIVE' : 'PAUSED';
    this.db.prepare('UPDATE telegram_sources SET enabled = ?, status = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?')
      .run(enabled ? 1 : 0, status, now, sourceId, ownerUserId);
    return sourceFromRow(this.db.prepare('SELECT * FROM telegram_sources WHERE id = ?').get(sourceId));
  }

  revokeSource(ownerUserId, sourceId) {
    const now = iso(this.clock());
    const result = this.db.prepare("UPDATE telegram_sources SET enabled = 0, status = 'REVOKED', revoked_at = ?, updated_at = ? WHERE id = ? AND owner_user_id = ? AND revoked_at IS NULL")
      .run(now, now, sourceId, ownerUserId);
    if (Number(result.changes) !== 1) return false;
    this._clearSignalsForSource(sourceId, 'EXPIRED', now);
    return true;
  }

  getEnabledSourcesByChatId(connectorType, chatId, ownerUserId = null) {
    const params = [connectorType, String(chatId)];
    let ownerClause = '';
    if (ownerUserId) {
      ownerClause = ' AND s.owner_user_id = ?';
      params.push(ownerUserId);
    }
    const rows = this.db.prepare("SELECT s.*, c.status AS connector_status FROM telegram_sources s JOIN telegram_connectors c ON c.id = s.connector_id WHERE s.connector_type = ? AND s.provider_chat_id = ? AND s.enabled = 1 AND s.status = 'ACTIVE' AND s.revoked_at IS NULL AND c.status = 'ACTIVE'" + ownerClause)
      .all(...params);
    return rows.map(sourceFromRow);
  }

  updateBotMembershipByChatId(chatId, botMembershipStatus, canReadAllGroupMessages = false) {
    const now = iso(this.clock());
    const isMember = ['member', 'administrator', 'creator'].includes(String(botMembershipStatus));
    const rows = this.db.prepare("SELECT * FROM telegram_sources WHERE connector_type = 'BOT_API' AND provider_chat_id = ? AND revoked_at IS NULL")
      .all(String(chatId));
    for (const row of rows) {
      if (!isMember) {
        this.db.prepare("UPDATE telegram_sources SET enabled = 0, status = 'DISCONNECTED', visibility_status = 'DISCONNECTED', updated_at = ? WHERE id = ?")
          .run(now, row.id);
        this._clearSignalsForSource(row.id, 'EXPIRED', now);
        continue;
      }
      const visibility = (row.chat_type === 'group' || row.chat_type === 'supergroup') &&
        !canReadAllGroupMessages && botMembershipStatus !== 'administrator' && botMembershipStatus !== 'creator'
        ? 'PARTIAL' : 'FULL';
      const wasDisconnected = row.status === 'DISCONNECTED';
      const enabled = row.enabled === 1 && !wasDisconnected;
      const status = wasDisconnected ? 'DISCOVERED' : row.status === 'PAUSED' ? 'PAUSED' : enabled ? 'ACTIVE' : 'DISCOVERED';
      this.db.prepare('UPDATE telegram_sources SET enabled = ?, status = ?, visibility_status = ?, updated_at = ? WHERE id = ?')
        .run(enabled ? 1 : 0, status, visibility, now, row.id);
    }
    return rows.length;
  }

  listSources(ownerUserId, connectorType = null) {
    const rows = connectorType
      ? this.db.prepare('SELECT * FROM telegram_sources WHERE owner_user_id = ? AND connector_type = ? AND revoked_at IS NULL ORDER BY display_name COLLATE NOCASE')
        .all(ownerUserId, connectorType)
      : this.db.prepare('SELECT * FROM telegram_sources WHERE owner_user_id = ? AND revoked_at IS NULL ORDER BY connector_type, display_name COLLATE NOCASE')
        .all(ownerUserId);
    return rows.map(sourceFromRow);
  }

  getSource(ownerUserId, sourceId) {
    return sourceFromRow(this.db.prepare('SELECT * FROM telegram_sources WHERE id = ? AND owner_user_id = ? AND revoked_at IS NULL')
      .get(sourceId, ownerUserId));
  }

  saveMtprotoSession(ownerUserId, sessionString, telegramAccountId = null, telegramUsername = null) {
    if (typeof sessionString !== 'string' || sessionString.length < 20 || sessionString.length > 20000) {
      throw new TypeError('TELEGRAM_SESSION_INVALID');
    }
    const connector = this._ensureConnector(ownerUserId, 'MTPROTO', 'ACTIVE');
    const envelope = this.vault.encrypt(sessionString, 'telegram:mtproto:' + ownerUserId);
    const now = iso(this.clock());
    this.db.prepare("UPDATE telegram_connectors SET status = 'ACTIVE', session_ciphertext = ?, session_nonce = ?, session_tag = ?, encryption_version = ?, telegram_account_id = ?, telegram_username = ?, last_error_code = NULL, revoked_at = NULL, updated_at = ? WHERE id = ?")
      .run(envelope.ciphertext, envelope.nonce, envelope.tag, envelope.version,
        telegramAccountId == null ? null : String(telegramAccountId),
        typeof telegramUsername === 'string' ? telegramUsername.slice(0, 64) : null,
        now, connector.id);
    return this.getConnector(ownerUserId, 'MTPROTO');
  }

  getMtprotoSession(ownerUserId) {
    const row = this.db.prepare("SELECT id, session_ciphertext, session_nonce, session_tag, encryption_version FROM telegram_connectors WHERE owner_user_id = ? AND connector_type = 'MTPROTO' AND status = 'ACTIVE'")
      .get(ownerUserId);
    if (!row || !row.session_ciphertext) return null;
    const plaintext = this.vault.decrypt({
      version: row.encryption_version, ciphertext: row.session_ciphertext,
      nonce: row.session_nonce, tag: row.session_tag,
    }, 'telegram:mtproto:' + ownerUserId);
    try { return plaintext.toString('utf8'); }
    finally { plaintext.fill(0); }
  }

  listActiveMtprotoSessions() {
    const rows = this.db.prepare("SELECT owner_user_id FROM telegram_connectors WHERE connector_type = 'MTPROTO' AND status = 'ACTIVE' AND session_ciphertext IS NOT NULL").all();
    return rows.map((row) => ({
      ownerUserId: row.owner_user_id, sessionString: this.getMtprotoSession(row.owner_user_id),
    })).filter((item) => item.sessionString);
  }

  revokeMtprotoConnector(ownerUserId) {
    const now = iso(this.clock());
    const connector = this.db.prepare("SELECT id FROM telegram_connectors WHERE owner_user_id = ? AND connector_type = 'MTPROTO'")
      .get(ownerUserId);
    if (!connector) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare("UPDATE telegram_connectors SET status = 'REVOKED', session_ciphertext = '', session_nonce = '', session_tag = '', encryption_version = NULL, telegram_account_id = NULL, telegram_username = NULL, updated_at = ?, revoked_at = ? WHERE id = ?")
        .run(now, now, connector.id);
      this.db.prepare("UPDATE telegram_sources SET enabled = 0, status = 'REVOKED', revoked_at = ?, updated_at = ? WHERE connector_id = ? AND revoked_at IS NULL")
        .run(now, now, connector.id);
      this.db.prepare("UPDATE telegram_signal_cards SET status = 'EXPIRED', excerpt = '', symbol = NULL, side = NULL, entry_price = NULL, stop_price = NULL, targets_json = '[]', timeframe = NULL, stated_leverage = NULL, native_source_link = NULL, review_reason = 'SOURCE_REVOKED', updated_at = ? WHERE connector_id = ? AND status NOT IN ('DISMISSED','EXPIRED')")
        .run(now, connector.id);
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  markConnectorStatus(ownerUserId, connectorType, status, errorCode = null) {
    const connector = this._ensureConnector(ownerUserId, connectorType, status);
    this.db.prepare('UPDATE telegram_connectors SET status = ?, last_error_code = ?, updated_at = ? WHERE id = ?')
      .run(status, errorCode, iso(this.clock()), connector.id);
  }

  ingestSignal({ source, updateKey, providerMessageId, providerUpdateId,
    messageTimestamp, editTimestamp, nativeSourceLink, parsed }) {
    const nowMs = this.clock();
    const now = iso(nowMs);
    const expiresAt = iso(nowMs + SIGNAL_TTL_MS);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const activeSource = this.db.prepare("SELECT s.*, c.status AS connector_status FROM telegram_sources s JOIN telegram_connectors c ON c.id = s.connector_id WHERE s.id = ? AND s.owner_user_id = ? AND s.enabled = 1 AND s.status = 'ACTIVE' AND s.revoked_at IS NULL AND c.status = 'ACTIVE'")
        .get(source.sourceId, source.ownerUserId);
      if (!activeSource) {
        this.db.exec('ROLLBACK');
        return { ok: false, ignored: true, reason: 'SOURCE_NOT_ENABLED' };
      }
      const receipt = this.db.prepare('INSERT OR IGNORE INTO telegram_update_receipts (id, owner_user_id, connector_id, update_key, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(randomUUID(), activeSource.owner_user_id, activeSource.connector_id, updateKey, now);
      if (Number(receipt.changes) !== 1) {
        this.db.exec('COMMIT');
        return { ok: true, duplicate: true, signal: null };
      }
      const existing = this.db.prepare('SELECT id, status FROM telegram_signal_cards WHERE owner_user_id = ? AND source_id = ? AND provider_message_id = ?')
        .get(activeSource.owner_user_id, activeSource.id, String(providerMessageId));
      if (existing && ['DISMISSED','EXPIRED'].includes(existing.status)) {
        this.db.exec('COMMIT');
        return { ok: true, ignored: true, reason: 'SIGNAL_ALREADY_CLOSED' };
      }
      const status = parsed.status === 'READY_FOR_ORDER_DRAFT' ? 'READY_FOR_ORDER_DRAFT' : 'NEEDS_REVIEW';
      const values = [
        parsed.excerpt || '', parsed.symbol || null, parsed.side || null,
        parsed.entryPrice || null, parsed.stopPrice || null, JSON.stringify(parsed.targets || []),
        parsed.timeframe || null, parsed.statedLeverage || null, parsed.parserVersion,
        JSON.stringify(parsed.ruleIds || []), status, parsed.reviewReason || null,
        parsed.isSponsored ? 1 : 0, messageTimestamp, editTimestamp, nativeSourceLink,
        providerUpdateId == null ? null : String(providerUpdateId), expiresAt, now,
      ];
      const signalId = existing?.id || randomUUID();
      if (existing) {
        this.db.prepare('UPDATE telegram_signal_cards SET excerpt = ?, symbol = ?, side = ?, entry_price = ?, stop_price = ?, targets_json = ?, timeframe = ?, stated_leverage = ?, parser_version = ?, rule_ids_json = ?, status = ?, review_reason = ?, is_sponsored = ?, message_timestamp = ?, edit_timestamp = ?, native_source_link = ?, provider_update_id = ?, expires_at = ?, updated_at = ? WHERE id = ?')
          .run(...values, signalId);
      } else {
        this.db.prepare('INSERT INTO telegram_signal_cards (id, owner_user_id, connector_id, source_id, connector_type, provider_chat_id, provider_message_id, provider_update_id, message_timestamp, edit_timestamp, native_source_link, excerpt, symbol, side, entry_price, stop_price, targets_json, timeframe, stated_leverage, parser_version, rule_ids_json, status, review_reason, is_sponsored, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(signalId, activeSource.owner_user_id, activeSource.connector_id, activeSource.id,
            activeSource.connector_type, activeSource.provider_chat_id, String(providerMessageId),
            providerUpdateId == null ? null : String(providerUpdateId), messageTimestamp,
            editTimestamp, nativeSourceLink, ...values.slice(0, 13), now, now, expiresAt);
      }
      this.db.prepare('UPDATE telegram_sources SET last_update_at = ?, updated_at = ? WHERE id = ?')
        .run(now, now, activeSource.id);
      this.db.prepare('UPDATE telegram_connectors SET last_update_at = ?, last_success_at = ?, last_error_code = NULL, updated_at = ? WHERE id = ?')
        .run(now, now, now, activeSource.connector_id);
      this.db.exec('COMMIT');
      return { ok: true, duplicate: false, signal: this.getSignalById(activeSource.owner_user_id, signalId) };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  _clearSignalsForSource(sourceId, status, now = iso(this.clock())) {
    this.db.prepare("UPDATE telegram_signal_cards SET status = ?, excerpt = '', symbol = NULL, side = NULL, entry_price = NULL, stop_price = NULL, targets_json = '[]', timeframe = NULL, stated_leverage = NULL, review_reason = 'SOURCE_REVOKED', updated_at = ? WHERE source_id = ? AND status NOT IN ('DISMISSED','EXPIRED')")
      .run(status, now, sourceId);
  }

  expireSignals(ownerUserId = null) {
    const now = iso(this.clock());
    const ownerClause = ownerUserId ? ' AND owner_user_id = ?' : '';
    const params = ownerUserId ? [now, now, ownerUserId] : [now, now];
    this.db.prepare("UPDATE telegram_signal_cards SET status = 'EXPIRED', excerpt = '', symbol = NULL, side = NULL, entry_price = NULL, stop_price = NULL, targets_json = '[]', timeframe = NULL, stated_leverage = NULL, native_source_link = NULL, review_reason = 'RETENTION_EXPIRED', updated_at = ? WHERE expires_at <= ? AND status NOT IN ('DISMISSED','EXPIRED')" + ownerClause)
      .run(...params);
  }

  _signalQuery(where, params) {
    const row = this.db.prepare('SELECT s.*, src.display_name, src.username, src.chat_type FROM telegram_signal_cards s JOIN telegram_sources src ON src.id = s.source_id ' + where)
      .get(...params);
    return signalFromRow(row);
  }

  getSignalById(ownerUserId, signalId) {
    return this._signalQuery('WHERE s.id = ? AND s.owner_user_id = ?', [signalId, ownerUserId]);
  }

  getSignalForDraft(ownerUserId, signalId, { includeMtproto = true } = {}) {
    this.expireSignals(ownerUserId);
    return this._signalQuery(`JOIN telegram_connectors c ON c.id = s.connector_id
      WHERE s.id = ? AND s.owner_user_id = ? AND s.status = 'READY_FOR_ORDER_DRAFT' AND s.expires_at > ?
        AND src.enabled = 1 AND src.status = 'ACTIVE' AND src.revoked_at IS NULL AND c.status = 'ACTIVE'
        AND (? = 1 OR src.connector_type = 'BOT_API')`,
      [signalId, ownerUserId, iso(this.clock()), Number(includeMtproto)]);
  }

  listSignals(ownerUserId, limit = 20, { sourceId = null, includeMtproto = true } = {}) {
    this.expireSignals(ownerUserId);
    const safeLimit = Math.max(1, Math.min(50, Number.isInteger(limit) ? limit : 20));
    const rows = this.db.prepare(`SELECT s.*, src.display_name, src.username, src.chat_type
      FROM telegram_signal_cards s JOIN telegram_sources src ON src.id = s.source_id
      JOIN telegram_connectors c ON c.id = s.connector_id
      WHERE s.owner_user_id = ? AND s.status IN ('NEW','NEEDS_REVIEW','READY_FOR_ORDER_DRAFT')
        AND src.enabled = 1 AND src.status = 'ACTIVE' AND src.revoked_at IS NULL AND c.status = 'ACTIVE'
        AND (? IS NULL OR s.source_id = ?) AND (? = 1 OR src.connector_type = 'BOT_API')
      ORDER BY s.created_at DESC LIMIT ?`).all(ownerUserId, sourceId, sourceId, Number(includeMtproto), safeLimit);
    return rows.map(signalFromRow);
  }

  dismissSignal(ownerUserId, signalId) {
    const now = iso(this.clock());
    const result = this.db.prepare("UPDATE telegram_signal_cards SET status = 'DISMISSED', excerpt = '', symbol = NULL, side = NULL, entry_price = NULL, stop_price = NULL, targets_json = '[]', timeframe = NULL, stated_leverage = NULL, native_source_link = NULL, review_reason = 'USER_DISMISSED', dismissed_at = ?, updated_at = ? WHERE id = ? AND owner_user_id = ? AND status IN ('NEW','NEEDS_REVIEW','READY_FOR_ORDER_DRAFT')")
      .run(now, now, signalId, ownerUserId);
    return Number(result.changes) === 1;
  }

  getSummary(ownerUserId, options) {
    const bot = this.getConnector(ownerUserId, 'BOT_API');
    const mtproto = this.getConnector(ownerUserId, 'MTPROTO');
    const identity = this.getBotIdentity(ownerUserId);
    return {
      botApi: { ...bot, identityLinked: Boolean(identity), identity },
      mtproto: mtproto || { connectorType: 'MTPROTO', status: 'UNLINKED', telegramUsername: null },
      sources: this.listSources(ownerUserId),
      signals: this.listSignals(ownerUserId, 20, options),
    };
  }
}
