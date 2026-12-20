import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getManagerStorageDir } from '@/config/managerBrand';
import { getCodexDbPath } from '@/utils/paths';

const BACKUP_SCHEMA_VERSION = 1;
const MAX_GENERATIONS = 3;
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

interface BackupFileIntegrity {
  path: string;
  size: number;
  sha256: string;
}

interface BackupManifestV1 {
  schemaVersion: 1;
  generationId: string;
  createdAt: string;
  generationDigest: string;
  files: BackupFileIntegrity[];
}

function sha256(contents: Buffer | string): string {
  return createHash('sha256').update(contents).digest('hex');
}

function fileIntegrity(filePath: string, relativePath: string): BackupFileIntegrity {
  const contents = fs.readFileSync(filePath);
  return { path: relativePath, size: contents.length, sha256: sha256(contents) };
}

function generationDigest(files: BackupFileIntegrity[]): string {
  return sha256(
    JSON.stringify([...files].sort((left, right) => left.path.localeCompare(right.path))),
  );
}

function assertPrivateFile(filePath: string): void {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('BACKUP_FILE_NOT_REGULAR');
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    throw new Error('BACKUP_FILE_PERMISSIONS_INVALID');
  }
}

function assertPrivateDirectory(directoryPath: string): void {
  const stat = fs.lstatSync(directoryPath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('BACKUP_DIRECTORY_NOT_REGULAR');
  }
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    throw new Error('BACKUP_DIRECTORY_PERMISSIONS_INVALID');
  }
}

function assertDatabaseHealthy(databasePath: string): void {
  assertPrivateFile(databasePath);
  if (fs.statSync(databasePath).size === 0) throw new Error('CODEX_DATABASE_EMPTY');
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const result = database.pragma('quick_check') as Array<Record<string, unknown>>;
    if (result.length !== 1 || Object.values(result[0] ?? {})[0] !== 'ok') {
      throw new Error('CODEX_DATABASE_QUICK_CHECK_FAILED');
    }
  } finally {
    database.close();
  }
}

function safeSqliteString(value: string): string {
  return value.replaceAll("'", "''");
}

function parseManifest(filePath: string): BackupManifestV1 {
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<BackupManifestV1>;
  if (
    value.schemaVersion !== BACKUP_SCHEMA_VERSION ||
    typeof value.generationId !== 'string' ||
    !/^[A-Za-z0-9.-]{1,160}$/u.test(value.generationId) ||
    typeof value.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.generationDigest !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(value.generationDigest) ||
    !Array.isArray(value.files) ||
    value.files.length !== 1
  ) {
    throw new Error('BACKUP_MANIFEST_INVALID');
  }
  const files = value.files as BackupFileIntegrity[];
  if (
    files.some(
      (file) =>
        file.path !== 'codex.db' ||
        !Number.isSafeInteger(file.size) ||
        file.size <= 0 ||
        !/^[a-f0-9]{64}$/u.test(file.sha256),
    ) ||
    generationDigest(files) !== value.generationDigest
  ) {
    throw new Error('BACKUP_MANIFEST_INVALID');
  }
  return value as BackupManifestV1;
}

function verifyGeneration(
  generationPath: string,
  expectedGenerationId = path.basename(generationPath),
): BackupManifestV1 {
  assertPrivateDirectory(generationPath);
  assertPrivateFile(path.join(generationPath, 'manifest.json'));
  const manifest = parseManifest(path.join(generationPath, 'manifest.json'));
  if (manifest.generationId !== expectedGenerationId) {
    throw new Error('BACKUP_GENERATION_ID_MISMATCH');
  }
  for (const file of manifest.files) {
    const target = path.join(generationPath, file.path);
    assertPrivateFile(target);
    const integrity = fileIntegrity(target, file.path);
    if (integrity.size !== file.size || integrity.sha256 !== file.sha256) {
      throw new Error('BACKUP_DIGEST_MISMATCH');
    }
  }
  assertDatabaseHealthy(path.join(generationPath, 'codex.db'));
  return manifest;
}

function listGenerations(backupRoot: string): string[] {
  if (!fs.existsSync(backupRoot)) return [];
  return fs
    .readdirSync(backupRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => path.join(backupRoot, entry.name))
    .sort((left, right) => right.localeCompare(left));
}

function cleanupStaleCandidates(backupRoot: string): void {
  for (const entry of fs.readdirSync(backupRoot, { withFileTypes: true })) {
    if (!entry.name.startsWith('.candidate-')) continue;
    const candidatePath = path.join(backupRoot, entry.name);
    const stat = fs.lstatSync(candidatePath);
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    fs.rmSync(candidatePath, { recursive: true, force: true });
  }
}

interface ManagerStateBackupOptions {
  databasePath?: string;
  managerRoot?: string;
}

export function createManagerStateBackup(
  options: ManagerStateBackupOptions = {},
): BackupManifestV1 {
  const managerRoot = options.managerRoot ?? getManagerStorageDir();
  const databasePath = options.databasePath ?? getCodexDbPath();
  assertDatabaseHealthy(databasePath);
  const backupRoot = path.join(managerRoot, 'backups');
  fs.mkdirSync(backupRoot, { recursive: true, mode: DIRECTORY_MODE });
  fs.chmodSync(backupRoot, DIRECTORY_MODE);
  cleanupStaleCandidates(backupRoot);
  const generationId = `${new Date().toISOString().replace(/[:.]/gu, '-')}.${randomUUID()}`;
  const temporary = path.join(backupRoot, `.candidate-${generationId}`);
  const destination = path.join(backupRoot, generationId);
  fs.mkdirSync(temporary, { mode: DIRECTORY_MODE });

  try {
    const backupDatabase = path.join(temporary, 'codex.db');
    const database = new Database(databasePath, { readonly: true, fileMustExist: true });
    try {
      database.exec(`VACUUM INTO '${safeSqliteString(backupDatabase)}'`);
    } finally {
      database.close();
    }
    fs.chmodSync(backupDatabase, FILE_MODE);

    const files = fs
      .readdirSync(temporary)
      .filter((file) => file !== 'manifest.json')
      .sort()
      .map((file) => fileIntegrity(path.join(temporary, file), file));
    const manifest: BackupManifestV1 = {
      schemaVersion: 1,
      generationId,
      createdAt: new Date().toISOString(),
      generationDigest: generationDigest(files),
      files,
    };
    fs.writeFileSync(
      path.join(temporary, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      {
        encoding: 'utf8',
        mode: FILE_MODE,
      },
    );
    verifyGeneration(temporary, generationId);
    // Doğrulama, atomik taşıma sonrasındaki gerçek generation kimliğiyle tekrarlanır.
    fs.renameSync(temporary, destination);
    verifyGeneration(destination);

    const valid = listGenerations(backupRoot).filter((generation) => {
      try {
        verifyGeneration(generation);
        return true;
      } catch {
        return false;
      }
    });
    for (const expired of valid.slice(MAX_GENERATIONS)) {
      fs.rmSync(expired, { recursive: true, force: true });
    }
    return manifest;
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
}

export function prepareManagerStateForStartup(options: ManagerStateBackupOptions = {}): void {
  const managerRoot = options.managerRoot ?? getManagerStorageDir();
  const databasePath = options.databasePath ?? getCodexDbPath();
  const backupRoot = path.join(managerRoot, 'backups');
  const sidecars = ['-wal', '-shm', '-journal'];
  const primary = fs.lstatSync(databasePath, { throwIfNoEntry: false });
  if (primary) {
    if (!primary.isFile()) throw new Error('CODEX_DATABASE_NOT_REGULAR');
    fs.chmodSync(databasePath, FILE_MODE);
    try {
      assertDatabaseHealthy(databasePath);
      return;
    } catch (error) {
      // Locks, permission errors and native module failures are not corruption.
      const code = error instanceof Error && 'code' in error ? error.code : null;
      if (
        code !== 'SQLITE_CORRUPT' &&
        code !== 'SQLITE_NOTADB' &&
        !(
          error instanceof Error &&
          ['CODEX_DATABASE_EMPTY', 'CODEX_DATABASE_QUICK_CHECK_FAILED'].includes(error.message)
        )
      )
        throw error;
    }
  } else {
    const name = path.basename(databasePath);
    const priorState = fs
      .readdirSync(path.dirname(databasePath))
      .some(
        (entry) =>
          entry.startsWith(name + '.corrupt.') ||
          sidecars.some((suffix) => entry === name + suffix),
      );
    if (!priorState && !fs.existsSync(backupRoot)) return;
  }

  // A quarantine remains evidence of an existing profile across restarts.
  const quarantine = databasePath + '.corrupt.' + randomUUID();
  if (primary) fs.renameSync(databasePath, quarantine);
  for (const suffix of sidecars) {
    const file = databasePath + suffix;
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile()) throw new Error('CODEX_DATABASE_NOT_REGULAR');
    fs.renameSync(file, quarantine + suffix);
    fs.chmodSync(quarantine + suffix, FILE_MODE);
  }

  let restore: string | null = null;
  for (const generation of listGenerations(backupRoot)) {
    try {
      verifyGeneration(generation);
      restore = generation;
      break;
    } catch {
      const quarantine = path.join(
        backupRoot,
        `.corrupt-${path.basename(generation)}.${randomUUID()}`,
      );
      fs.renameSync(generation, quarantine);
    }
  }

  if (!restore) throw new Error('SAFE_STARTUP_RECOVERY_UNAVAILABLE');
  const temporary = `${databasePath}.${process.pid}.${randomUUID()}.restore`;
  fs.copyFileSync(path.join(restore, 'codex.db'), temporary, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(temporary, FILE_MODE);
  assertDatabaseHealthy(temporary);
  fs.renameSync(temporary, databasePath);
  assertDatabaseHealthy(databasePath);
}
