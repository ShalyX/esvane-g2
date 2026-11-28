export function applyNotionalCapRemovalMigration(db, clock = () => Date.now()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'trade_settings'").get();
    if (table) {
      const columns = db.prepare('PRAGMA table_info(trade_settings)').all();
      if (columns.some((column) => column.name === 'max_order_notional')) {
        db.exec('ALTER TABLE trade_settings DROP COLUMN max_order_notional');
      }
    }
    if (!db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(5)) {
      db.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES(?, ?, ?)')
        .run(5, 'remove_custom_order_notional_cap', new Date(clock()).toISOString());
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
