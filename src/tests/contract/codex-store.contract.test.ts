import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureCodexDatabaseInitialized } from '../../codex/codexStore/schemaInit';

describe('Codex SQLite store contract', () => {
  let tempDir: string | null = null;

  afterEach(() => {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  });

  it('yalnız Codex hesap yöneticisi tablolarını kurar', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-db-'));
    const dbPath = path.join(tempDir, 'codex.db');
    ensureCodexDatabaseInitialized(dbPath);
    const db = new Database(dbPath);

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual([
      'codex_accounts',
      'codex_settings',
      'codex_switch_transactions',
      'schema_migrations',
    ]);
    expect(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([
      { version: 10 },
    ]);

    db.prepare(
      `INSERT INTO codex_accounts (
        id, email, account_id, auth_mode, workspace_is_default,
        identity_key, encrypted_auth_json, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'codex-1',
      'codex@example.com',
      'acct-1',
      'chatgpt',
      0,
      'acct-1',
      'encrypted-value',
      1,
      0,
      1,
      1,
    );
    expect(db.prepare('SELECT email FROM codex_accounts WHERE id = ?').get('codex-1')).toEqual({
      email: 'codex@example.com',
    });
    db.close();
  });

  it('senkron şema başlangıcında yedek generation oluşturmaz', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-fast-start-'));
    const dbPath = path.join(tempDir, 'codex.db');
    ensureCodexDatabaseInitialized(dbPath);
    ensureCodexDatabaseInitialized(dbPath);

    expect(fs.existsSync(path.join(tempDir, 'backups'))).toBe(false);
  });

  it('tamamlanmış hesap geçişini aynı transaction kimliğiyle idempotent günceller', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-switch-'));
    const dbPath = path.join(tempDir, 'codex.db');
    ensureCodexDatabaseInitialized(dbPath);
    const db = new Database(dbPath);
    const upsert = db.prepare(
      `INSERT INTO codex_switch_transactions (transaction_id, target_account_ref, result_json, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(transaction_id) DO UPDATE SET
         target_account_ref = excluded.target_account_ref,
         result_json = excluded.result_json,
         created_at = excluded.created_at`,
    );

    upsert.run('tx-1', 'hesap-a', '{"code":"completed"}', 1);
    upsert.run('tx-1', 'hesap-b', '{"code":"rolled_back"}', 2);

    expect(db.prepare('SELECT * FROM codex_switch_transactions').all()).toEqual([
      {
        transaction_id: 'tx-1',
        target_account_ref: 'hesap-b',
        result_json: '{"code":"rolled_back"}',
        created_at: 2,
      },
    ]);
    expect(() => upsert.run('tx-2', 'hesap-a', '{}', -1)).toThrow();
    db.close();
  });

  it('preserves existing accounts and settings on repeated initialization', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-db-'));
    const dbPath = path.join(tempDir, 'codex.db');
    ensureCodexDatabaseInitialized(dbPath);
    const before = new Database(dbPath);
    before.exec(`
      ALTER TABLE codex_accounts DROP COLUMN priority;
      ALTER TABLE codex_accounts DROP COLUMN last_quota_drop_at;
      UPDATE schema_migrations SET version=9;
      INSERT INTO codex_accounts (id, account_id, identity_key, encrypted_auth_json, created_at, updated_at, is_active)
      VALUES ('a','test','test','sealed',1,2,1);
      INSERT INTO codex_settings VALUES ('setting','keep');
    `);
    before.close();
    ensureCodexDatabaseInitialized(dbPath);
    ensureCodexDatabaseInitialized(dbPath);
    const after = new Database(dbPath);
    expect(after.prepare('SELECT * FROM codex_accounts').get()).toMatchObject({
      id: 'a',
      encrypted_auth_json: 'sealed',
      is_active: 1,
      priority: 0,
      last_quota_drop_at: null,
      updated_at: 2,
    });
    expect(after.prepare('SELECT value FROM codex_settings').pluck().get()).toBe('keep');
    after.close();
  });

  it.each([8, 11])('leaves an unsupported database at version %i untouched', (version) => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-schema-'));
    const file = path.join(tempDir, 'codex.db');
    const db = new Database(file);
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY); CREATE TABLE preserved(value TEXT); INSERT INTO preserved VALUES ('marker')",
    );
    db.prepare('INSERT INTO schema_migrations VALUES (?)').run(version);
    db.close();
    const before = fs.readFileSync(file);
    expect(() => ensureCodexDatabaseInitialized(file)).toThrow(
      'CODEX_UNSUPPORTED_DATABASE_VERSION',
    );
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });
});
