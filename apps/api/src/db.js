import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyMultiTenantIdentityMigration } from './migrations/001_multi_tenant_identity.js';
import { applyTradeExecutionMigration } from './migrations/002_trade_execution.js';
import { applyTelegramIntegrationsMigration } from './migrations/004_telegram_integrations.js';

export function openDatabase(databasePath) {
  if (databasePath !== ':memory:') {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }

  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA secure_delete = ON;');
  if (databasePath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');

  db.exec("CREATE TABLE IF NOT EXISTS exchange_connections (id TEXT PRIMARY KEY, provider TEXT NOT NULL CHECK (provider = 'BINANCE'), environment TEXT NOT NULL CHECK (environment = 'SPOT_TESTNET'), api_key_ciphertext TEXT NOT NULL, api_key_nonce TEXT NOT NULL, api_key_tag TEXT NOT NULL, api_secret_ciphertext TEXT NOT NULL, api_secret_nonce TEXT NOT NULL, api_secret_tag TEXT NOT NULL, encryption_version INTEGER NOT NULL, masked_api_key TEXT NOT NULL, account_uid TEXT, permissions_json TEXT NOT NULL, can_trade INTEGER NOT NULL CHECK (can_trade IN (0, 1)), trade_permission_verified INTEGER NOT NULL CHECK (trade_permission_verified IN (0, 1)), connected_at TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED')))");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_active_binance_testnet_connection ON exchange_connections(provider, environment) WHERE status = 'ACTIVE'");
  db.exec("CREATE TABLE IF NOT EXISTS setup_tokens (token_hash TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES exchange_connections(id), created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS pairing_challenges (id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, poll_token_hash TEXT NOT NULL, device_label TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'DELIVERED', 'EXPIRED')), created_at TEXT NOT NULL, expires_at TEXT NOT NULL, connection_id TEXT REFERENCES exchange_connections(id), session_id TEXT, delivery_ciphertext TEXT, delivery_nonce TEXT, delivery_tag TEXT, delivery_expires_at TEXT, delivered_at TEXT)");
  db.exec("CREATE TABLE IF NOT EXISTS device_sessions (id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES exchange_connections(id), token_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, last_seen_at TEXT)");
  db.exec('CREATE INDEX IF NOT EXISTS idx_pairing_status_expiry ON pairing_challenges(status, expires_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_connection ON device_sessions(connection_id, revoked_at)');

  db.exec("CREATE TABLE IF NOT EXISTS companion_sessions (id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES exchange_connections(id), scopes_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, last_seen_at TEXT)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_companion_sessions_connection ON companion_sessions(connection_id, revoked_at)");
  db.exec("CREATE TABLE IF NOT EXISTS companion_access_tokens (token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES companion_sessions(id), created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_companion_access_session ON companion_access_tokens(session_id, revoked_at)");
  db.exec("CREATE TABLE IF NOT EXISTS companion_refresh_tokens (token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES companion_sessions(id), created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT, revoked_at TEXT, replaced_by_hash TEXT)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_companion_refresh_session ON companion_refresh_tokens(session_id, revoked_at)");
  db.exec("CREATE TABLE IF NOT EXISTS companion_preferences (connection_id TEXT PRIMARY KEY REFERENCES exchange_connections(id), selected_symbol TEXT NOT NULL, updated_at TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS price_alerts (id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES exchange_connections(id), symbol TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('ABOVE', 'BELOW')), target_price TEXT NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
  db.exec('CREATE INDEX IF NOT EXISTS idx_price_alerts_connection ON price_alerts(connection_id, enabled, created_at)');

  applyMultiTenantIdentityMigration(db);
  applyTradeExecutionMigration(db);
  applyTelegramIntegrationsMigration(db);

  return db;
}
