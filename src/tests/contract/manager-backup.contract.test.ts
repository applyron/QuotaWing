import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createManagerStateBackup,
  prepareManagerStateForStartup,
} from '@/codex/codexStore/backupManager';

let root: string | null = null;

function createDatabase(databasePath: string, value: string): void {
  const database = new Database(databasePath);
  database.exec('CREATE TABLE state(value TEXT NOT NULL)');
  database.prepare('INSERT INTO state(value) VALUES (?)').run(value);
  database.close();
  fs.chmodSync(databasePath, 0o600);
}

afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = null;
});

describe('QuotaWing doğrulanmış Codex yedekleme sözleşmesi', () => {
  it('sağlıklı ana DB varken başlangıçta eski generationları taramaz veya karantinaya almaz', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-fast-start-'));
    const databasePath = path.join(root, 'codex.db');
    createDatabase(databasePath, 'sağlıklı');
    const corruptGeneration = path.join(root, 'backups', '2026-01-01-invalid');
    fs.mkdirSync(corruptGeneration, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(corruptGeneration, 'manifest.json'), 'bozuk', { mode: 0o600 });

    prepareManagerStateForStartup({ databasePath, managerRoot: root });

    expect(fs.existsSync(corruptGeneration)).toBe(true);
    expect(
      fs.readdirSync(path.join(root, 'backups')).some((entry) => entry.startsWith('.corrupt-')),
    ).toBe(false);
  });

  it('Codex DB için en fazla üç doğrulanmış nesil tutar', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-backup-'));
    const databasePath = path.join(root, 'codex.db');
    createDatabase(databasePath, 'ilk');

    for (let index = 0; index < 4; index += 1) {
      createManagerStateBackup({ databasePath, managerRoot: root });
    }

    const generations = fs
      .readdirSync(path.join(root, 'backups'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
    expect(generations).toHaveLength(3);
    for (const generation of generations) {
      const manifest = fs.readFileSync(
        path.join(root, 'backups', generation.name, 'manifest.json'),
        'utf8',
      );
      expect(JSON.parse(manifest).files).toHaveLength(1);
      expect(JSON.parse(manifest).files[0].path).toBe('codex.db');
    }
  });

  it('önceki yarım kalmış candidate dizinini yeni atomik yedekten önce temizler', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-backup-candidate-'));
    const databasePath = path.join(root, 'codex.db');
    createDatabase(databasePath, 'sağlıklı');
    const staleCandidate = path.join(root, 'backups', '.candidate-stale-owned');
    fs.mkdirSync(staleCandidate, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(staleCandidate, 'partial'), 'yarım', { mode: 0o600 });

    createManagerStateBackup({ databasePath, managerRoot: root });

    expect(fs.existsSync(staleCandidate)).toBe(false);
  });

  it('bozuk DByi karantinaya alıp en yeni geçerli nesilden döner', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-restore-'));
    const databasePath = path.join(root, 'codex.db');
    createDatabase(databasePath, 'geçerli');
    createManagerStateBackup({ databasePath, managerRoot: root });
    fs.writeFileSync(databasePath, 'bozuk sqlite');

    prepareManagerStateForStartup({ databasePath, managerRoot: root });

    const restored = new Database(databasePath, { readonly: true });
    expect(restored.prepare('SELECT value FROM state').pluck().get()).toBe('geçerli');
    restored.close();
    expect(fs.readdirSync(root).some((entry) => entry.startsWith('codex.db.corrupt.'))).toBe(true);
  });

  it('ana dosya eksikse doğrulanmış yedeği geri yükler', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-missing-'));
    const databasePath = path.join(root, 'codex.db');
    createDatabase(databasePath, 'saved');
    createManagerStateBackup({ databasePath, managerRoot: root });
    fs.unlinkSync(databasePath);
    prepareManagerStateForStartup({ databasePath, managerRoot: root });
    const restored = new Database(databasePath, { readonly: true });
    try {
      expect(restored.prepare('SELECT value FROM state').pluck().get()).toBe('saved');
    } finally {
      restored.close();
    }
  });

  it('boş ana dosyayı ve eski SQLite yan dosyalarını geri yüklenen nesilden ayırır', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-recovery-'));
    const databasePath = path.join(root, 'codex.db');
    createDatabase(databasePath, 'saved');
    createManagerStateBackup({ databasePath, managerRoot: root });
    fs.truncateSync(databasePath, 0);
    fs.writeFileSync(databasePath + '-wal', 'uncommitted');
    prepareManagerStateForStartup({ databasePath, managerRoot: root });
    expect(
      fs
        .readdirSync(root)
        .some((file) => file.startsWith('codex.db.corrupt.') && file.endsWith('-wal')),
    ).toBe(true);
    const db = new Database(databasePath, { readonly: true });
    try {
      expect(db.prepare('SELECT value FROM state').pluck().get()).toBe('saved');
    } finally {
      db.close();
    }
  });

  it('geçerli dönüş nesli yoksa boş DB oluşturmadan güvenli başlangıç hatası verir', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-restore-fail-'));
    const databasePath = path.join(root, 'codex.db');
    fs.writeFileSync(databasePath, 'bozuk sqlite', { mode: 0o600 });

    expect(() => prepareManagerStateForStartup({ databasePath, managerRoot: root! })).toThrow(
      'SAFE_STARTUP_RECOVERY_UNAVAILABLE',
    );
    expect(() => prepareManagerStateForStartup({ databasePath, managerRoot: root! })).toThrow(
      'SAFE_STARTUP_RECOVERY_UNAVAILABLE',
    );
    expect(fs.existsSync(databasePath)).toBe(false);
    expect(fs.readdirSync(root).some((entry) => entry.startsWith('codex.db.corrupt.'))).toBe(true);
  });
});
