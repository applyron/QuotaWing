import fs from 'fs';
import path from 'path';
import { getCodexAccountsFallbackPath } from '../../utils/paths';
import { logger } from '../../utils/logger';
import { writePrivateFileAtomically } from '../../utils/privateAtomicFile';
import { getCodexIdentityKey } from '../codexIdentity';
import { codexAccounts } from './schema';
import type { CodexWorkspaceSummary } from '../types';

export interface PersistedCodexAccountRow {
  id: string;
  email: string | null;
  label: string | null;
  accountId: string;
  authMode: string | null;
  workspaceId: string | null;
  workspaceTitle: string | null;
  workspaceRole: string | null;
  workspaceIsDefault: number;
  identityKey: string;
  encryptedAuthJson: string;
  snapshotJson: string | null;
  priority?: number;
  lastQuotaDropAt?: number | null;
  isActive: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  lastRefreshedAt: number | null;
}

export type CodexAccountRow = typeof codexAccounts.$inferSelect | PersistedCodexAccountRow;

const fallbackPath = getCodexAccountsFallbackPath();
const fallbackBackupPath = `${fallbackPath}.bak`;

function ensureFallbackDirectoryExists(): void {
  const directory = path.dirname(fallbackPath);
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, { recursive: true });
  }
}

export function fallbackStoreExists(): boolean {
  return fs.existsSync(fallbackPath) || fs.existsSync(fallbackBackupPath);
}

export function sortRows<T extends Pick<PersistedCodexAccountRow, 'sortOrder' | 'createdAt'>>(
  rows: T[],
): T[] {
  return [...rows].sort((left, right) => {
    if (left.sortOrder !== right.sortOrder) {
      return left.sortOrder - right.sortOrder;
    }
    return left.createdAt - right.createdAt;
  });
}

function compareRowFreshness<
  T extends Pick<
    PersistedCodexAccountRow,
    'id' | 'isActive' | 'updatedAt' | 'lastRefreshedAt' | 'createdAt'
  >,
>(left: T, right: T): number {
  if (left.isActive !== right.isActive) {
    return right.isActive - left.isActive;
  }
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt - left.updatedAt;
  }
  if ((left.lastRefreshedAt ?? 0) !== (right.lastRefreshedAt ?? 0)) {
    return (right.lastRefreshedAt ?? 0) - (left.lastRefreshedAt ?? 0);
  }
  if (left.createdAt !== right.createdAt) {
    return right.createdAt - left.createdAt;
  }
  return left.id.localeCompare(right.id);
}

export function mapWorkspaceFromRow(
  row: Pick<
    PersistedCodexAccountRow,
    'workspaceId' | 'workspaceTitle' | 'workspaceRole' | 'workspaceIsDefault'
  >,
): CodexWorkspaceSummary | null {
  const workspaceId = row.workspaceId?.trim();
  if (!workspaceId) {
    return null;
  }
  return {
    id: workspaceId,
    title: row.workspaceTitle ?? null,
    role: row.workspaceRole ?? null,
    isDefault: row.workspaceIsDefault === 1,
  };
}

export function getRowIdentityKey(
  row: Pick<
    PersistedCodexAccountRow,
    'accountId' | 'workspaceId' | 'workspaceTitle' | 'workspaceRole' | 'workspaceIsDefault'
  > &
    Partial<Pick<PersistedCodexAccountRow, 'identityKey'>>,
): string {
  const normalizedIdentityKey = row.identityKey?.trim();
  if (normalizedIdentityKey) {
    return normalizedIdentityKey;
  }
  return getCodexIdentityKey({
    accountId: row.accountId,
    workspace: mapWorkspaceFromRow({
      workspaceId: row.workspaceId ?? null,
      workspaceTitle: row.workspaceTitle ?? null,
      workspaceRole: row.workspaceRole ?? null,
      workspaceIsDefault: row.workspaceIsDefault ?? 0,
    }),
  });
}

export function normalizeStoredRows(rows: CodexAccountRow[]): PersistedCodexAccountRow[] {
  const preferredByIdentityKey = new Map<string, PersistedCodexAccountRow>();
  for (const row of rows) {
    const normalizedRow: PersistedCodexAccountRow = {
      id: row.id,
      email: row.email ?? null,
      label: row.label ?? null,
      accountId: row.accountId,
      authMode: row.authMode ?? null,
      encryptedAuthJson: row.encryptedAuthJson,
      snapshotJson: row.snapshotJson ?? null,
      priority: row.priority === 1 || row.priority === -1 ? row.priority : 0,
      lastQuotaDropAt:
        row.lastQuotaDropAt &&
        Number.isSafeInteger(row.lastQuotaDropAt) &&
        row.lastQuotaDropAt > 0 &&
        row.lastQuotaDropAt <= 8640000000000000
          ? row.lastQuotaDropAt
          : null,
      isActive: row.isActive,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      lastRefreshedAt: row.lastRefreshedAt ?? null,
      workspaceId: row.workspaceId ?? null,
      workspaceTitle: row.workspaceTitle ?? null,
      workspaceRole: row.workspaceRole ?? null,
      workspaceIsDefault: row.workspaceIsDefault ?? 0,
      identityKey: getRowIdentityKey(row),
    };
    const existing = preferredByIdentityKey.get(normalizedRow.identityKey);
    if (!existing || compareRowFreshness(normalizedRow, existing) < 0) {
      preferredByIdentityKey.set(normalizedRow.identityKey, normalizedRow);
    }
  }

  const deduped = Array.from(preferredByIdentityKey.values());
  const activeRows = [...deduped].filter((row) => row.isActive === 1).sort(compareRowFreshness);
  const activeId = activeRows[0]?.id ?? null;
  return sortRows(
    deduped.map((row) => ({
      ...row,
      isActive: activeId ? (row.id === activeId ? 1 : 0) : row.isActive,
    })),
  );
}

export function getExistingRowByIdentityKey(
  rows: CodexAccountRow[],
  identityKey: string,
): PersistedCodexAccountRow | null {
  return normalizeStoredRows(rows).find((row) => row.identityKey === identityKey) ?? null;
}

interface ParsedFallbackRows {
  rows: PersistedCodexAccountRow[];
  requiresRewrite: boolean;
}

function parseFallbackRowsFile(filePath: string): ParsedFallbackRows | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (
      !Array.isArray(parsed) ||
      parsed.some(
        (row) =>
          !row ||
          typeof row.id !== 'string' ||
          !row.id ||
          typeof row.accountId !== 'string' ||
          !row.accountId ||
          typeof row.encryptedAuthJson !== 'string' ||
          !row.encryptedAuthJson ||
          ![0, 1].includes(row.isActive) ||
          !Number.isFinite(row.createdAt) ||
          !Number.isFinite(row.updatedAt),
      )
    ) {
      return null;
    }
    const rows = parsed as PersistedCodexAccountRow[];
    const normalizedRows = normalizeStoredRows(rows);
    return {
      rows: normalizedRows,
      requiresRewrite: JSON.stringify(rows) !== JSON.stringify(normalizedRows),
    };
  } catch {
    return null;
  }
}

function tryRewriteFallbackRows(rows: PersistedCodexAccountRow[], reason: string): void {
  try {
    writeFallbackRows(rows);
  } catch (error) {
    logger.warn(`Failed to ${reason} Codex fallback account store`, error);
  }
}

export function readFallbackRows(): PersistedCodexAccountRow[] {
  ensureFallbackDirectoryExists();
  const primary = parseFallbackRowsFile(fallbackPath);
  if (primary) {
    if (primary.requiresRewrite) {
      tryRewriteFallbackRows(primary.rows, 'normalize');
    }
    return primary.rows;
  }
  const backup = parseFallbackRowsFile(fallbackBackupPath);
  if (backup) {
    tryRewriteFallbackRows(backup.rows, 'restore primary from backup for');
    return backup.rows;
  }
  if (fallbackStoreExists()) throw new Error('CODEX_FALLBACK_RECOVERY_UNAVAILABLE');
  return [];
}

export function writeFallbackRows(rows: PersistedCodexAccountRow[]): void {
  ensureFallbackDirectoryExists();
  const payload = JSON.stringify(normalizeStoredRows(rows), null, 2);
  writePrivateFileAtomically(fallbackPath, payload);
  try {
    writePrivateFileAtomically(fallbackBackupPath, payload);
  } catch (error) {
    logger.warn('Failed to write Codex fallback account backup', error);
  }
}

export function clearFallbackRows(): void {
  fs.rmSync(fallbackPath, { force: true });
  fs.rmSync(fallbackBackupPath, { force: true });
}

export function getNextSortOrderFromRows(rows: PersistedCodexAccountRow[]): number {
  if (rows.length === 0) {
    return 0;
  }
  return Math.max(...rows.map((row) => row.sortOrder)) + 1;
}
