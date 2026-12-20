import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { getCodexDbPath } from '../../utils/paths';
import { logger } from '../../utils/logger';
import { configureCodexDatabase } from './dbConnection';
import { prepareManagerStateForStartup } from './backupManager';

const SCHEMA_VERSION = 10;

function readSchemaVersion(db: Database.Database) {
  const tables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all(),
  );
  if (!tables.size) return;
  const version =
    tables.has('schema_migrations') &&
    db.prepare('SELECT max(version) FROM schema_migrations').pluck().get();
  if (version !== 9 && version !== SCHEMA_VERSION) {
    throw new Error('CODEX_UNSUPPORTED_DATABASE_VERSION');
  }
  for (const table of ['codex_accounts', 'codex_settings', 'codex_switch_transactions']) {
    if (!tables.has(table)) throw new Error('CODEX_INCOMPLETE_DATABASE');
  }
  return version;
}

export function ensureCodexDatabaseInitialized(dbPath: string = getCodexDbPath()): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  prepareManagerStateForStartup({ databasePath: dbPath, managerRoot: path.dirname(dbPath) });

  let db: Database.Database | null = null;
  try {
    db = new Database(dbPath);
    readSchemaVersion(db);
    configureCodexDatabase(db);
    const database = db;
    database
      .transaction(() => {
        if (readSchemaVersion(database) === 9) {
          database.exec(`
          ALTER TABLE codex_accounts ADD COLUMN priority INTEGER NOT NULL DEFAULT 0 CHECK(priority IN (-1,0,1));
          ALTER TABLE codex_accounts ADD COLUMN last_quota_drop_at INTEGER;
        `);
        }
        database.exec(`
      CREATE TABLE IF NOT EXISTS codex_accounts (
        id TEXT PRIMARY KEY,
        email TEXT,
        label TEXT,
        account_id TEXT NOT NULL,
        auth_mode TEXT,
        workspace_id TEXT,
        workspace_title TEXT,
        workspace_role TEXT,
        workspace_is_default INTEGER NOT NULL DEFAULT 0,
        identity_key TEXT NOT NULL,
        encrypted_auth_json TEXT NOT NULL,
        snapshot_json TEXT,
        priority INTEGER NOT NULL DEFAULT 0 CHECK(priority IN (-1,0,1)),
        last_quota_drop_at INTEGER,
        is_active INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_refreshed_at INTEGER
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_codex_accounts_identity_key
      ON codex_accounts(identity_key);

      CREATE INDEX IF NOT EXISTS idx_codex_accounts_sort_order
      ON codex_accounts(sort_order, created_at);

      CREATE TABLE IF NOT EXISTS codex_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS codex_switch_transactions (
        transaction_id TEXT PRIMARY KEY,
        target_account_ref TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL CHECK(created_at >= 0)
      );

      CREATE INDEX IF NOT EXISTS idx_codex_switch_transactions_created_at
      ON codex_switch_transactions(created_at);
    `);
        database
          .prepare(
            'INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
          )
          .run(SCHEMA_VERSION, 'quotawing', new Date().toISOString());
      })
      .immediate();
  } catch (error) {
    logger.error('Codex hesabı veritabanı başlatılamadı', error);
    throw error;
  } finally {
    db?.close();
    if (fs.existsSync(dbPath)) fs.chmodSync(dbPath, 0o600);
  }
}
