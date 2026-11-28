import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { applyMultiTenantIdentityMigration, createUserRecord, linkUserIdentity } from '../src/migrations/001_multi_tenant_identity.js';
function columns(db, table) { return db.prepare('PRAGMA table_info(' + table + ')').all().map((column) => column.name); }

test('fresh database has provider-neutral identity, device grants and owner-scoped schema', () => {
  const db = openDatabase(':memory:');
  try {
    for (const table of ['users','user_identities','user_sessions','paired_devices','device_trade_capabilities']) assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table), table);
    for (const table of ['exchange_connections','setup_tokens','pairing_challenges','device_sessions','companion_sessions','companion_preferences','price_alerts']) assert.ok(columns(db,table).includes('owner_user_id'),table);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version=1').get().count,1);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='one_active_binance_testnet_connection'").get(), undefined);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='one_active_binance_testnet_connection_per_user'").get());
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version=2').get().count, 1);
  } finally { db.close(); }
});

test('legacy connection records survive migration without guessed ownership', () => {
  const db = openDatabase(':memory:');
  try {
    db.prepare("INSERT INTO exchange_connections(id,provider,environment,api_key_ciphertext,api_key_nonce,api_key_tag,api_secret_ciphertext,api_secret_nonce,api_secret_tag,encryption_version,masked_api_key,account_uid,permissions_json,can_trade,trade_permission_verified,connected_at,status) VALUES(?,'BINANCE','SPOT_TESTNET',?,?,?,?,?,?,1,?,NULL,'[]',0,0,?,'ACTIVE')")
      .run('legacy-connection','cipher-key','key-nonce','key-tag','cipher-secret','secret-nonce','secret-tag','****1234','2026-11-25T00:00:00.000Z');
    applyMultiTenantIdentityMigration(db);
    const row = db.prepare('SELECT id,api_key_ciphertext,api_secret_ciphertext,owner_user_id,status FROM exchange_connections WHERE id=?').get('legacy-connection');
    assert.equal(row.id, 'legacy-connection');
    assert.equal(row.api_key_ciphertext, 'cipher-key');
    assert.equal(row.api_secret_ciphertext, 'cipher-secret');
    assert.equal(row.owner_user_id, null);
    assert.equal(row.status, 'ACTIVE');
  } finally { db.close(); }
});

test('reopening a migrated database repairs the legacy global index', () => {
  const directory = mkdtempSync(join(tmpdir(), 'esvane-owner-migration-'));
  const databasePath = join(directory, 'identity.sqlite');
  let db;
  try {
    db = openDatabase(databasePath);
    const firstOwner = createUserRecord(db);
    const secondOwner = createUserRecord(db);
    const insertConnection = "INSERT INTO exchange_connections(id,owner_user_id,provider,environment,api_key_ciphertext,api_key_nonce,api_key_tag,api_secret_ciphertext,api_secret_nonce,api_secret_tag,encryption_version,masked_api_key,permissions_json,can_trade,trade_permission_verified,connected_at,status) VALUES(?,?,'BINANCE','SPOT_TESTNET','','','','','','',1,'test','[]',1,1,?,'ACTIVE')";
    const connectedAt = '2026-11-27T00:00:00.000Z';
    db.prepare(insertConnection).run('testnet-one', firstOwner, connectedAt);
    db.exec("CREATE UNIQUE INDEX one_active_binance_testnet_connection ON exchange_connections(provider, environment) WHERE status = 'ACTIVE'");
    db.close();

    db = openDatabase(databasePath);
    db.prepare(insertConnection).run('testnet-two', secondOwner, connectedAt);
    assert.throws(() => db.prepare(insertConnection).run('testnet-duplicate', firstOwner, connectedAt), /UNIQUE constraint failed/);
    db.close();

    db = openDatabase(databasePath);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM exchange_connections WHERE status = 'ACTIVE'").get().count, 2);
  } finally {
    if (db?.isOpen) db.close();
    for (const suffix of ['', '-shm', '-wal']) rmSync(databasePath + suffix, { force: true });
    rmdirSync(directory);
  }
});

test('migration is idempotent and identity links are unique by provider subject', () => {
  const db = openDatabase(':memory:');
  try {
    applyMultiTenantIdentityMigration(db);
    applyMultiTenantIdentityMigration(db);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version=1').get().count,1);
    const userId = createUserRecord(db,{id:'user-one',now:'2026-11-25T00:00:00.000Z'});
    const identity = linkUserIdentity(db,{userId,provider:'oidc-example',providerSubject:'subject-123',verifiedAt:'2026-11-25T00:00:00.000Z',now:'2026-11-25T00:00:00.000Z'});
    assert.equal(identity.userId,'user-one');
    assert.throws(() => linkUserIdentity(db,{userId,provider:'oidc-example',providerSubject:'subject-123'}),/UNIQUE constraint failed/);
    assert.throws(() => linkUserIdentity(db,{userId:'missing-user',provider:'oidc-example',providerSubject:'subject-456'}),/FOREIGN KEY constraint failed/);
  } finally { db.close(); }
});

test('legacy schema can be upgraded without assuming any owner identity', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec("CREATE TABLE exchange_connections(id TEXT PRIMARY KEY,provider TEXT NOT NULL,environment TEXT NOT NULL,status TEXT NOT NULL,connected_at TEXT NOT NULL)");
    db.exec("CREATE TABLE setup_tokens(token_hash TEXT PRIMARY KEY, expires_at TEXT, revoked_at TEXT)");
    db.exec("CREATE TABLE pairing_challenges(id TEXT PRIMARY KEY, status TEXT, expires_at TEXT)");
    db.exec("CREATE TABLE device_sessions(id TEXT PRIMARY KEY, revoked_at TEXT, expires_at TEXT)");
    db.exec("CREATE TABLE companion_sessions(id TEXT PRIMARY KEY, revoked_at TEXT, expires_at TEXT)");
    db.exec("CREATE TABLE companion_preferences(connection_id TEXT PRIMARY KEY)");
    db.exec("CREATE TABLE price_alerts(id TEXT PRIMARY KEY, enabled INTEGER, created_at TEXT)");
    db.prepare("INSERT INTO exchange_connections(id,provider,environment,status,connected_at) VALUES('legacy','BINANCE','SPOT_TESTNET','ACTIVE','2026-11-25T00:00:00.000Z')").run();
    applyMultiTenantIdentityMigration(db);
    for (const table of ['exchange_connections','setup_tokens','pairing_challenges','device_sessions','companion_sessions','companion_preferences','price_alerts']) assert.ok(columns(db,table).includes('owner_user_id'),table);
    assert.equal(db.prepare('SELECT owner_user_id FROM exchange_connections WHERE id=?').get('legacy').owner_user_id,null);
  } finally { db.close(); }
});
