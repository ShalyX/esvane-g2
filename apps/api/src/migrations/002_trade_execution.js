export function applyTradeExecutionMigration(db, clock = () => Date.now()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS trade_settings (
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connection_id TEXT NOT NULL REFERENCES exchange_connections(id),
      symbol TEXT NOT NULL,
      quote_asset TEXT NOT NULL,
      max_spread_bps INTEGER NOT NULL CHECK (max_spread_bps BETWEEN 1 AND 10000),
      max_order_notional TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_user_id, connection_id, symbol)
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS trade_capability_challenges (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connection_id TEXT NOT NULL REFERENCES exchange_connections(id),
      paired_device_id TEXT NOT NULL REFERENCES paired_devices(id),
      code_hash TEXT NOT NULL UNIQUE,
      poll_token_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','DELIVERED','EXPIRED')),
      capability_id TEXT REFERENCES device_trade_capabilities(id),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      delivery_ciphertext TEXT,
      delivery_nonce TEXT,
      delivery_tag TEXT,
      delivery_expires_at TEXT,
      delivered_at TEXT
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS trade_intents (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connection_id TEXT NOT NULL REFERENCES exchange_connections(id),
      paired_device_id TEXT REFERENCES paired_devices(id),
      origin TEXT NOT NULL CHECK (origin IN ('MANUAL','TELEGRAM')),
      source_signal_id TEXT,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
      order_type TEXT NOT NULL CHECK (order_type = 'LIMIT'),
      time_in_force TEXT NOT NULL CHECK (time_in_force = 'GTC'),
      price TEXT NOT NULL,
      quantity TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('DRAFT','PREVIEW_READY','AWAITING_G2_CONFIRMATION','SUBMITTING','SUBMISSION_UNKNOWN','ACCEPTED','NEW','PARTIALLY_FILLED','FILLED','CANCELED','EXPIRED','REJECTED','BLOCKED','INVALIDATED','REJECTED_BY_USER')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS trade_previews (
      id TEXT PRIMARY KEY,
      intent_id TEXT NOT NULL REFERENCES trade_intents(id),
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connection_id TEXT NOT NULL REFERENCES exchange_connections(id),
      paired_device_id TEXT NOT NULL REFERENCES paired_devices(id),
      device_session_id TEXT NOT NULL REFERENCES device_sessions(id),
      preview_version INTEGER NOT NULL,
      canonical_order_json TEXT NOT NULL,
      canonical_order_hash TEXT NOT NULL,
      market_snapshot_json TEXT NOT NULL,
      account_snapshot_json TEXT NOT NULL,
      exchange_info_hash TEXT NOT NULL,
      risk_snapshot_json TEXT NOT NULL,
      confirmation_nonce_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('AWAITING_G2_CONFIRMATION','CONSUMED','INVALIDATED','EXPIRED')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      confirmed_at TEXT,
      consumed_at TEXT
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS exchange_orders (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connection_id TEXT NOT NULL REFERENCES exchange_connections(id),
      paired_device_id TEXT NOT NULL REFERENCES paired_devices(id),
      intent_id TEXT NOT NULL REFERENCES trade_intents(id),
      preview_id TEXT NOT NULL UNIQUE REFERENCES trade_previews(id),
      client_order_id TEXT NOT NULL UNIQUE,
      provider_order_id TEXT,
      idempotency_key TEXT NOT NULL,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
      order_type TEXT NOT NULL CHECK (order_type = 'LIMIT'),
      price TEXT NOT NULL,
      original_quantity TEXT NOT NULL,
      executed_quantity TEXT NOT NULL DEFAULT '0',
      cumulative_quote TEXT NOT NULL DEFAULT '0',
      provider_status TEXT,
      status TEXT NOT NULL CHECK (status IN ('SUBMITTING','SUBMISSION_UNKNOWN','ACCEPTED','NEW','PARTIALLY_FILLED','FILLED','CANCEL_REQUESTED','CANCEL_UNKNOWN','CANCEL_ACCEPTED','CANCELED','EXPIRED','REJECTED')),
      last_reconciled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (owner_user_id, idempotency_key)
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS trade_audit_events (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      connection_id TEXT NOT NULL REFERENCES exchange_connections(id),
      paired_device_id TEXT REFERENCES paired_devices(id),
      intent_id TEXT REFERENCES trade_intents(id),
      order_id TEXT REFERENCES exchange_orders(id),
      event_type TEXT NOT NULL,
      safe_metadata_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`);

    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_active_trade_capability_per_device ON device_trade_capabilities(paired_device_id) WHERE revoked_at IS NULL');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_paired_device_per_session ON paired_devices(device_session_id) WHERE device_session_id IS NOT NULL');
    db.exec('CREATE INDEX IF NOT EXISTS idx_trade_capability_challenges_owner ON trade_capability_challenges(owner_user_id, connection_id, status, expires_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_trade_intents_owner ON trade_intents(owner_user_id, connection_id, status, updated_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_trade_previews_owner ON trade_previews(owner_user_id, paired_device_id, status, expires_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_exchange_orders_owner ON exchange_orders(owner_user_id, connection_id, created_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_trade_audit_owner ON trade_audit_events(owner_user_id, created_at)');

    if (!db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(3)) {
      db.prepare(`INSERT OR IGNORE INTO paired_devices
        (id, owner_user_id, device_session_id, label, trade_enabled, created_at, revoked_at, last_seen_at)
        SELECT lower(hex(randomblob(16))), s.owner_user_id, s.id,
          COALESCE((SELECT p.device_label FROM pairing_challenges p WHERE p.session_id = s.id ORDER BY p.created_at DESC LIMIT 1), 'Even Realities G2'),
          0, s.created_at, s.revoked_at, s.last_seen_at
        FROM device_sessions s
        WHERE s.owner_user_id IS NOT NULL`).run();
      db.prepare('INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)')
        .run(3, 'trade_execution_foundation', new Date(clock()).toISOString());
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
