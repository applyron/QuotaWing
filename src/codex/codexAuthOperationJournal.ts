import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { getManagerStorageDir } from '../config/managerBrand';
import { stableStringify } from '../utils/deterministicJson';
import { redactSecretsFromText } from '../utils/secretRedaction';
import { getCodexAccessTokenExpiryMs } from './codexAuthFreshness';
import type { CodexAuthFile, CodexSessionSnapshot } from './types';

const JOURNAL_FILE_NAME = 'codex_auth_operations.jsonl';
const JOURNAL_RETENTION_LIMIT = 1000;

export type CodexAuthOperationType =
  'activate' | 'refresh' | 'login' | 'repair' | 'logout' | 'delete' | 'snapshot_update';

type CodexAuthOperationOutcome = 'success' | 'failure';

interface CodexAuthOperationWriterProcess {
  pid: number;
  platform: NodeJS.Platform;
  title: string;
  execPathHash: string | null;
}

interface CodexAuthOperationJournalEntry {
  operationId: string;
  operationType: CodexAuthOperationType;
  outcome: CodexAuthOperationOutcome;
  accountIdHash: string | null;
  identityKey: string | null;
  beforeAuthHash: string | null;
  afterAuthHash: string | null;
  accessExp: number | null;
  authMtimeMs: number | null;
  refreshHash: string | null;
  // The session state (ready/requires_login/unavailable) written by a
  // 'snapshot_update' operation, so a requires_login quarantine and its
  // triggering reason/errorMessage can be found directly in the journal
  // instead of being inferred from surrounding activate/refresh entries.
  sessionState: CodexSessionSnapshot['state'] | null;
  writerProcess: CodexAuthOperationWriterProcess;
  startedAt: number;
  completedAt: number;
  rollbackAvailable: boolean;
  rollbackResult: string | null;
  reason: string | null;
  errorMessage: string | null;
}

interface RecordCodexAuthOperationInput {
  operationId?: string;
  operationType: CodexAuthOperationType;
  outcome?: CodexAuthOperationOutcome;
  accountId?: string | null;
  identityKey?: string | null;
  beforeAuthFile?: CodexAuthFile | null;
  afterAuthFile?: CodexAuthFile | null;
  authMtimeMs?: number | null;
  sessionState?: CodexSessionSnapshot['state'] | null;
  startedAt?: number;
  completedAt?: number;
  rollbackAvailable?: boolean;
  rollbackResult?: string | null;
  reason?: string | null;
  errorMessage?: string | null;
}

function getJournalDirectory(): string {
  const directory = getManagerStorageDir();
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

export function getCodexAuthOperationJournalPath(): string {
  return path.join(getJournalDirectory(), JOURNAL_FILE_NAME);
}

function hashJournalValue(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function hashAuthFile(authFile: CodexAuthFile | null | undefined): string | null {
  return authFile ? hashJournalValue(stableStringify(authFile)) : null;
}

function sanitizeJournalText(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  return redactSecretsFromText(value).slice(0, 1000);
}

function getWriterProcess(): CodexAuthOperationWriterProcess {
  return {
    pid: process.pid,
    platform: process.platform,
    title: process.title,
    execPathHash: hashJournalValue(process.execPath),
  };
}

function getSelectedAuthFile(input: RecordCodexAuthOperationInput): CodexAuthFile | null {
  return input.afterAuthFile ?? input.beforeAuthFile ?? null;
}

function pruneJournalFileIfNeeded(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length <= JOURNAL_RETENTION_LIMIT) {
    return;
  }

  fs.writeFileSync(filePath, `${lines.slice(-JOURNAL_RETENTION_LIMIT).join('\n')}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function recordCodexAuthOperation(
  input: RecordCodexAuthOperationInput,
): CodexAuthOperationJournalEntry | null {
  try {
    const selectedAuthFile = getSelectedAuthFile(input);
    const completedAt = input.completedAt ?? Date.now();
    const entry: CodexAuthOperationJournalEntry = {
      operationId: input.operationId ?? randomUUID(),
      operationType: input.operationType,
      outcome: input.outcome ?? 'success',
      accountIdHash: hashJournalValue(input.accountId ?? selectedAuthFile?.tokens?.account_id),
      identityKey: hashJournalValue(input.identityKey),
      beforeAuthHash: hashAuthFile(input.beforeAuthFile),
      afterAuthHash: hashAuthFile(input.afterAuthFile),
      accessExp: getCodexAccessTokenExpiryMs(selectedAuthFile),
      authMtimeMs: typeof input.authMtimeMs === 'number' ? input.authMtimeMs : null,
      refreshHash: hashJournalValue(selectedAuthFile?.tokens?.refresh_token),
      sessionState: input.sessionState ?? null,
      writerProcess: getWriterProcess(),
      startedAt: input.startedAt ?? completedAt,
      completedAt,
      rollbackAvailable: input.rollbackAvailable ?? false,
      rollbackResult: sanitizeJournalText(input.rollbackResult),
      reason: sanitizeJournalText(input.reason),
      errorMessage:
        input.errorMessage && !/^(?:[A-Z][A-Z0-9_]{1,100}|token_revoked)$/.test(input.errorMessage)
          ? '[REDACTED]'
          : sanitizeJournalText(input.errorMessage),
    };

    const filePath = getCodexAuthOperationJournalPath();
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    pruneJournalFileIfNeeded(filePath);
    return entry;
  } catch {
    return null;
  }
}

export function readCodexAuthOperationJournalEntries(): CodexAuthOperationJournalEntry[] {
  try {
    const filePath = getCodexAuthOperationJournalPath();
    if (!fs.existsSync(filePath)) {
      return [];
    }

    return fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CodexAuthOperationJournalEntry);
  } catch {
    return [];
  }
}
