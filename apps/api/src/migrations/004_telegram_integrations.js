export function applyTelegramIntegrationsMigration(db, clock = () => Date.now()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS telegram_connectors (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connector_type TEXT NOT NULL CHECK (connector_type IN ('BOT_API','MTPROTO')),
      status TEXT NOT NULL CHECK (status IN ('UNLINKED','ACTIVE','PAUSED','AUTH_REQUIRED','DEGRADED','REVOKED')),
      session_ciphertext TEXT,
      session_nonce TEXT,
      session_tag TEXT,
      encryption_version INTEGER,
      telegram_account_id TEXT,
      telegram_username TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_update_at TEXT,
      last_success_at TEXT,
      last_error_code TEXT,
      revoked_at TEXT,
      UNIQUE(owner_user_id, connector_type)
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS telegram_bot_identities (
      owner_user_id TEXT PRIMARY KEY REFERENCES users(id),
      telegram_user_id TEXT NOT NULL UNIQUE,
      username TEXT,
      first_name TEXT,
      linked_at TEXT NOT NULL
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS telegram_bot_link_challenges (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      code_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS telegram_sources (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connector_id TEXT NOT NULL REFERENCES telegram_connectors(id),
      connector_type TEXT NOT NULL CHECK (connector_type IN ('BOT_API','MTPROTO')),
      provider_chat_id TEXT NOT NULL,
      chat_type TEXT NOT NULL CHECK (chat_type IN ('channel','supergroup','group','unknown')),
      display_name TEXT NOT NULL,
      username TEXT,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
      visibility_status TEXT NOT NULL CHECK (visibility_status IN ('FULL','PARTIAL','UNKNOWN','DISCONNECTED')),
      status TEXT NOT NULL CHECK (status IN ('DISCOVERED','ACTIVE','PAUSED','DISCONNECTED','REVOKED')),
      added_by_telegram_user_id TEXT,
      last_update_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT,
      UNIQUE(owner_user_id, connector_id, provider_chat_id)
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS telegram_update_receipts (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connector_id TEXT NOT NULL REFERENCES telegram_connectors(id),
      update_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(owner_user_id, connector_id, update_key)
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS telegram_signal_cards (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connector_id TEXT NOT NULL REFERENCES telegram_connectors(id),
      source_id TEXT NOT NULL REFERENCES telegram_sources(id),
      connector_type TEXT NOT NULL CHECK (connector_type IN ('BOT_API','MTPROTO')),
      provider_chat_id TEXT NOT NULL,
      provider_message_id TEXT NOT NULL,
      provider_update_id TEXT,
      message_timestamp TEXT NOT NULL,
      edit_timestamp TEXT,
      native_source_link TEXT,
      excerpt TEXT NOT NULL DEFAULT '',
      symbol TEXT,
      side TEXT CHECK (side IN ('BUY','SELL') OR side IS NULL),
      entry_price TEXT,
      stop_price TEXT,
      targets_json TEXT NOT NULL DEFAULT '[]',
      timeframe TEXT,
      stated_leverage TEXT,
      parser_version TEXT NOT NULL,
      rule_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('NEW','NEEDS_REVIEW','READY_FOR_ORDER_DRAFT','DISMISSED','EXPIRED')),
      review_reason TEXT,
      is_sponsored INTEGER NOT NULL DEFAULT 0 CHECK (is_sponsored IN (0,1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      dismissed_at TEXT,
      UNIQUE(owner_user_id, source_id, provider_message_id)
    )`);

    db.exec('CREATE INDEX IF NOT EXISTS idx_telegram_connectors_owner ON telegram_connectors(owner_user_id, connector_type, status)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_telegram_sources_owner ON telegram_sources(owner_user_id, connector_type, status, enabled)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_telegram_sources_chat ON telegram_sources(connector_type, provider_chat_id, status, enabled)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_telegram_update_receipts_owner ON telegram_update_receipts(owner_user_id, connector_id, created_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_telegram_signals_owner ON telegram_signal_cards(owner_user_id, status, created_at DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_telegram_signals_source ON telegram_signal_cards(source_id, provider_message_id)');

    if (!db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(4)) {
      db.prepare('INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)')
        .run(4, 'telegram_dual_connectors_and_signal_pipeline', new Date(clock()).toISOString());
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
