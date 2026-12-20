import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { getCodexAccountsFallbackPath, getCodexDbPath } from '../../utils/paths';
import { logger } from '../../utils/logger';
import { openCodexDrizzleConnection } from './dbConnection';
import { ensureCodexDatabaseInitialized } from './schemaInit';
import * as schema from './schema';

type CodexOrm = BetterSQLite3Database<typeof schema>;

interface CodexDbOwnerConnection {
  raw: ReturnType<typeof openCodexDrizzleConnection>['raw'];
  orm: CodexOrm;
}

interface CodexDbScopedConnection {
  raw: CodexDbOwnerConnection['raw'];
  orm: CodexOrm;
}

let ownerConnection: CodexDbOwnerConnection | null = null;
let unavailableWarningLogged = false;

function hasNativeModuleFailureSignature(message: string): boolean {
  return (
    message.includes('better_sqlite3.node') ||
    message.includes('keyring') ||
    message.includes('NODE_MODULE_VERSION') ||
    message.includes('compiled against a different Node.js version') ||
    message.includes("Cannot find module 'better-sqlite3'")
  );
}

export function isCodexStorageUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }

  const candidate = error as { message?: unknown; stack?: unknown; cause?: unknown };
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  const stack = typeof candidate.stack === 'string' ? candidate.stack : '';
  return (
    hasNativeModuleFailureSignature(message) ||
    hasNativeModuleFailureSignature(stack) ||
    Boolean(candidate.cause && isCodexStorageUnavailableError(candidate.cause))
  );
}

export function logCodexStorageUnavailable(context: string, error: unknown): void {
  if (unavailableWarningLogged) {
    return;
  }

  unavailableWarningLogged = true;
  logger.warn(`${context}. Güvenli fallback deposu kullanılacak.`, error);
}

export function getCodexDbConnection(): CodexDbScopedConnection {
  if (!ownerConnection) {
    const dbPath = getCodexDbPath();
    ensureCodexDatabaseInitialized(dbPath);
    ownerConnection = openCodexDrizzleConnection(dbPath);
  }

  return { raw: ownerConnection.raw, orm: ownerConnection.orm };
}

// Do not initialize or recover a database just to decide whether a new key is safe.
export function hasProtectedAccountData(): boolean {
  const fallback = getCodexAccountsFallbackPath();
  return (
    fs.existsSync(fallback) ||
    fs.existsSync(fallback + '.bak') ||
    !canUnlockAccountStore(() => false)
  );
}

// An unreadable row must not hide other usable accounts. Stop at the first
// authenticated record. An empty database has no prior key to validate.
export function canUnlockAccountStore(authenticates: (record: string) => boolean): boolean {
  const databasePath = getCodexDbPath();
  if (!ownerConnection && !fs.lstatSync(databasePath, { throwIfNoEntry: false })) return true;
  const database =
    ownerConnection?.raw ?? new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    let empty = true;
    for (const record of database
      .prepare('SELECT encrypted_auth_json FROM codex_accounts')
      .pluck()
      .iterate()) {
      empty = false;
      if (typeof record === 'string' && authenticates(record)) return true;
    }
    return empty;
  } finally {
    if (!ownerConnection) database.close();
  }
}

export function initializeCodexStore(): void {
  getCodexDbConnection();
}

export function closeCodexStore(): void {
  ownerConnection?.raw.close();
  ownerConnection = null;
}
