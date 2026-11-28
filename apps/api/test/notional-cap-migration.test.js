import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { applyNotionalCapRemovalMigration } from '../src/migrations/005_remove_user_notional_cap.js';

test('legacy trade settings migration removes the custom cap and preserves spread protection', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    db.exec('CREATE TABLE trade_settings (owner_user_id TEXT NOT NULL, connection_id TEXT NOT NULL, symbol TEXT NOT NULL, quote_asset TEXT NOT NULL, max_spread_bps INTEGER NOT NULL, max_order_notional TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (owner_user_id, connection_id, symbol))');
    db.prepare('INSERT INTO trade_settings (owner_user_id, connection_id, symbol, quote_asset, max_spread_bps, max_order_notional, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('owner-1', 'connection-1', 'BTCUSDT', 'USDT', 18, '25.00', '2026-11-28T10:00:00.000Z');
    const clock = () => Date.parse('2026-11-28T11:00:00.000Z');
    applyNotionalCapRemovalMigration(db, clock);
    applyNotionalCapRemovalMigration(db, clock);
    const columns = db.prepare('PRAGMA table_info(trade_settings)').all().map((column) => column.name);
    assert.ok(!columns.includes('max_order_notional'));
    assert.ok(columns.includes('max_spread_bps'));
    const row = db.prepare('SELECT owner_user_id, connection_id, symbol, quote_asset, max_spread_bps, updated_at FROM trade_settings').get();
    assert.deepEqual({ ...row }, {
      owner_user_id: 'owner-1', connection_id: 'connection-1', symbol: 'BTCUSDT', quote_asset: 'USDT',
      max_spread_bps: 18, updated_at: '2026-11-28T10:00:00.000Z',
    });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 5').get().count, 1);
  } finally {
    db.close();
  }
});
