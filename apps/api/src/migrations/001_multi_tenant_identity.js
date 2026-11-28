import { randomUUID } from 'node:crypto';
const OWNER_TABLES = ['exchange_connections','setup_tokens','pairing_challenges','device_sessions','companion_sessions','companion_preferences','price_alerts'];
function tableColumns(db, name) { return new Set(db.prepare('PRAGMA table_info(' + name + ')').all().map((column) => column.name)); }
function addOwnerColumnIfMissing(db, name) {
  if (!tableColumns(db, name).has('owner_user_id')) db.exec('ALTER TABLE ' + name + ' ADD COLUMN owner_user_id TEXT REFERENCES users(id)');
}
export function applyMultiTenantIdentityMigration(db, clock = () => Date.now()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    db.exec("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED','DELETED')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT)");
    db.exec("CREATE TABLE IF NOT EXISTS user_identities (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), provider TEXT NOT NULL, provider_subject TEXT NOT NULL, verified_at TEXT, created_at TEXT NOT NULL, UNIQUE(provider, provider_subject))");
    db.exec("CREATE INDEX IF NOT EXISTS idx_user_identities_user ON user_identities(user_id, created_at)");
    db.exec("CREATE TABLE IF NOT EXISTS user_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, last_seen_at TEXT)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id, revoked_at, expires_at)");
    db.exec("CREATE TABLE IF NOT EXISTS paired_devices (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id), device_session_id TEXT REFERENCES device_sessions(id), label TEXT NOT NULL, device_fingerprint_hash TEXT, trade_enabled INTEGER NOT NULL DEFAULT 0 CHECK(trade_enabled IN (0,1)), created_at TEXT NOT NULL, revoked_at TEXT, last_seen_at TEXT)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_paired_devices_owner ON paired_devices(owner_user_id, revoked_at)");
    db.exec("CREATE TABLE IF NOT EXISTS device_trade_capabilities (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id), connection_id TEXT NOT NULL REFERENCES exchange_connections(id), paired_device_id TEXT NOT NULL REFERENCES paired_devices(id), token_hash TEXT NOT NULL UNIQUE, scopes_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, last_seen_at TEXT)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_trade_capabilities_owner ON device_trade_capabilities(owner_user_id, revoked_at, expires_at)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_trade_capabilities_device ON device_trade_capabilities(paired_device_id, revoked_at)");
    if (!db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(1)) {
      for (const name of OWNER_TABLES) addOwnerColumnIfMissing(db, name);
      db.exec("CREATE INDEX IF NOT EXISTS idx_exchange_connections_owner ON exchange_connections(owner_user_id, status, connected_at)");
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_active_binance_testnet_connection_per_user ON exchange_connections(owner_user_id, provider, environment) WHERE status = 'ACTIVE' AND owner_user_id IS NOT NULL");
      db.exec("CREATE INDEX IF NOT EXISTS idx_setup_tokens_owner ON setup_tokens(owner_user_id, expires_at, revoked_at)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_pairing_challenges_owner ON pairing_challenges(owner_user_id, status, expires_at)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_device_sessions_owner ON device_sessions(owner_user_id, revoked_at, expires_at)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_companion_sessions_owner ON companion_sessions(owner_user_id, revoked_at, expires_at)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_companion_preferences_owner ON companion_preferences(owner_user_id)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_price_alerts_owner ON price_alerts(owner_user_id, enabled, created_at)");
      db.prepare('INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)').run(1,'multi_tenant_identity_foundation',new Date(clock()).toISOString());
    }
    // Earlier startup code could recreate the legacy index after migration 2 ran.
    db.exec('DROP INDEX IF EXISTS one_active_binance_testnet_connection');
    if (!db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(2)) {
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_active_binance_testnet_connection_per_user ON exchange_connections(owner_user_id, provider, environment) WHERE status = 'ACTIVE' AND owner_user_id IS NOT NULL");
      db.prepare('INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)').run(2,'owner_scoped_active_connections',new Date(clock()).toISOString());
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function createUserRecord(db, { id = randomUUID(), now = new Date().toISOString() } = {}) {
  db.prepare("INSERT INTO users(id,status,created_at,updated_at) VALUES(?,'ACTIVE',?,?)").run(id,now,now);
  return id;
}
export function linkUserIdentity(db, { userId, provider, providerSubject, verifiedAt = null, now = new Date().toISOString() }) {
  if (typeof userId !== 'string' || !userId || typeof provider !== 'string' || !/^[a-z][a-z0-9._-]{1,63}$/.test(provider) || typeof providerSubject !== 'string' || !providerSubject || providerSubject.length > 512) throw new TypeError('USER_IDENTITY_INVALID');
  const id = randomUUID();
  db.prepare('INSERT INTO user_identities(id,user_id,provider,provider_subject,verified_at,created_at) VALUES(?,?,?,?,?,?)').run(id,userId,provider,providerSubject,verifiedAt,now);
  return { id,userId,provider,providerSubject,verifiedAt,createdAt:now };
}
