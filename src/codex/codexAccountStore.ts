import { historyStore } from '../protection/history';
import type { Archive } from '../protection/archive';
import { observedQuotaDrop } from './codexQuota';
import { randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { asc, eq, or } from 'drizzle-orm';
import { getCodexDbConnection, isCodexStorageUnavailableError } from './codexStore/storage';
import { codexAccounts } from './codexStore/schema';
import { decrypt, encrypt } from '../utils/security';
import { getCodexIdentityKey } from './codexIdentity';
import { CodexAccountRecordSchema } from './schemas';
import { shouldReplaceStoredCodexAuth } from './codexAuthFreshness';
import { recordCodexAuthOperation, type CodexAuthOperationType } from './codexAuthOperationJournal';
import {
  clearFallbackRows,
  fallbackStoreExists,
  getExistingRowByIdentityKey,
  getNextSortOrderFromRows,
  getRowIdentityKey,
  mapWorkspaceFromRow,
  normalizeStoredRows,
  readFallbackRows,
  sortRows,
  writeFallbackRows,
  type CodexAccountRow,
  type PersistedCodexAccountRow,
} from './codexStore/fallbackAccountStore';
import type {
  CodexAccountRecord,
  CodexAccountSnapshot,
  CodexAuthFile,
  CodexWorkspaceSummary,
  CodexQuotaSnapshot,
} from './types';

function getDb() {
  return getCodexDbConnection();
}

let codexStoreWriteQueue: Promise<void> = Promise.resolve();
const codexStoreWriteContext = new AsyncLocalStorage<{ active: boolean }>();

function runSerializedCodexStoreWrite<T>(action: () => Promise<T>): Promise<T> {
  // Only an active owner in this async call chain may re-enter. Independent
  // callers, and descendants that outlive their owner, must join the queue.
  if (codexStoreWriteContext.getStore()?.active) {
    return action();
  }

  const result = codexStoreWriteQueue.then(() => {
    const owner = { active: true };
    return codexStoreWriteContext.run(owner, async () => {
      try {
        return await action();
      } finally {
        owner.active = false;
      }
    });
  });
  codexStoreWriteQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function reconcileFallbackRowsIntoDatabase(): void {
  if (!fallbackStoreExists()) {
    return;
  }

  const fallbackRows = readFallbackRows();
  const { orm } = getDb();
  const mergedRows = normalizeStoredRows([
    ...orm.select().from(codexAccounts).all(),
    ...fallbackRows,
  ]);

  orm.transaction((tx) => {
    tx.delete(codexAccounts).run();

    if (mergedRows.length > 0) {
      tx.insert(codexAccounts).values(mergedRows).run();
    }
  });

  clearFallbackRows();
}

async function ensureFallbackRowsReconciled(): Promise<void> {
  if (!fallbackStoreExists()) {
    return;
  }

  await runSerializedCodexStoreWrite(async () => {
    if (!fallbackStoreExists()) {
      return;
    }

    reconcileFallbackRowsIntoDatabase();
  });
}

function shouldUseFallbackCodexStore(error: unknown): boolean {
  if (isCodexStorageUnavailableError(error)) {
    return true;
  }

  if (!(error instanceof Error)) {
    return false;
  }

  return (
    error.message.includes('better-sqlite3') ||
    error.message.includes('keyring') ||
    error.message.includes('NODE_MODULE_VERSION') ||
    error.message.includes('compiled against a different Node.js version')
  );
}

async function runWithFallback<T>(
  databaseAction: () => Promise<T> | T,
  fallbackAction: () => Promise<T> | T,
): Promise<T> {
  try {
    return await databaseAction();
  } catch (error) {
    if (!shouldUseFallbackCodexStore(error)) {
      throw error;
    }

    return await fallbackAction();
  }
}

function parseSnapshot(value: string | null): CodexAccountSnapshot | null {
  if (!value) {
    return null;
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    const result = CodexAccountRecordSchema.shape.snapshot.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function snapshotFields(
  row: CodexAccountRow | null | undefined,
  next: CodexAccountSnapshot | null,
) {
  const previous = parseSnapshot(row?.snapshotJson ?? null);
  // A slow background read can finish after a desktop notification.
  if (
    previous &&
    next?.session.state === 'ready' &&
    previous.session.state === 'ready' &&
    next.lastUpdatedAt < previous.lastUpdatedAt
  ) {
    next = {
      ...next,
      quota: previous.quota,
      quotaByLimitId: previous.quotaByLimitId,
      lastUpdatedAt: previous.lastUpdatedAt,
    };
  }
  const drop = observedQuotaDrop(previous, next);
  return {
    snapshotJson: next ? JSON.stringify(next) : null,
    lastQuotaDropAt:
      drop && drop > (row?.lastQuotaDropAt ?? 0) ? drop : (row?.lastQuotaDropAt ?? null),
  };
}

async function decryptRowAuthFile(
  row: Pick<PersistedCodexAccountRow, 'encryptedAuthJson'> | null | undefined,
  options?: { suppressExpectedSecurityLogs?: boolean },
): Promise<CodexAuthFile | null> {
  if (!row?.encryptedAuthJson) {
    return null;
  }

  const decrypted = await decrypt(row.encryptedAuthJson, {
    suppressAuthTagMismatchLog: options?.suppressExpectedSecurityLogs,
  });
  return JSON.parse(decrypted) as CodexAuthFile;
}

async function decryptRowAuthFileForJournal(
  row: Pick<PersistedCodexAccountRow, 'encryptedAuthJson'> | null | undefined,
): Promise<CodexAuthFile | null> {
  try {
    return await decryptRowAuthFile(row, { suppressExpectedSecurityLogs: true });
  } catch {
    return null;
  }
}

function mapRowToRecord(row: CodexAccountRow): CodexAccountRecord {
  return {
    id: row.id,
    email: row.email ?? null,
    label: row.label ?? null,
    accountId: row.accountId,
    authMode: row.authMode ?? null,
    workspace: mapWorkspaceFromRow({
      workspaceId: row.workspaceId ?? null,
      workspaceTitle: row.workspaceTitle ?? null,
      workspaceRole: row.workspaceRole ?? null,
      workspaceIsDefault: row.workspaceIsDefault ?? 0,
    }),
    isActive: Boolean(row.isActive),
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastRefreshedAt: row.lastRefreshedAt ?? null,
    priority: row.priority ?? 0,
    lastQuotaDropAt: row.lastQuotaDropAt ?? null,
    snapshot: parseSnapshot(row.snapshotJson),
  };
}

async function getNextSortOrder(): Promise<number> {
  await ensureFallbackRowsReconciled();
  const { orm } = getDb();
  const rows = normalizeStoredRows(
    orm.select().from(codexAccounts).orderBy(asc(codexAccounts.sortOrder)).all(),
  );
  if (rows.length === 0) {
    return 0;
  }
  return Math.max(...rows.map((row) => row.sortOrder)) + 1;
}

interface UpsertCodexAccountInput {
  existingId?: string | null;
  email: string | null;
  label?: string | null;
  accountId: string;
  authMode: string | null;
  workspace: CodexWorkspaceSummary | null;
  authFile: CodexAuthFile;
  snapshot: CodexAccountSnapshot | null;
  makeActive?: boolean;
  authOperationType?: CodexAuthOperationType;
  authOperationReason?: string | null;
  rollbackAvailable?: boolean;
}

interface UpdateCodexQuotaSnapshotInput {
  guard?: () => boolean;
  id: string;
  expectedIdentityKey: string;
  quota: CodexQuotaSnapshot;
  quotaByLimitId: Record<string, CodexQuotaSnapshot> | null;
  lastUpdatedAt: number;
}

export interface CodexAuthJournalContext {
  operationId?: string;
  operationType: CodexAuthOperationType;
  reason?: string | null;
  rollbackAvailable?: boolean;
  rollbackResult?: string | null;
}

function mergeQuotaIntoSnapshot(
  snapshot: CodexAccountSnapshot | null,
  input: UpdateCodexQuotaSnapshotInput,
): CodexAccountSnapshot | null {
  if (
    !snapshot ||
    snapshot.lastUpdatedAt > input.lastUpdatedAt ||
    (input.guard && (!input.guard() || snapshot.session.state !== 'ready'))
  ) {
    return null;
  }
  const old = snapshot.quota;
  const quota = { ...input.quota };
  if (
    old &&
    quota.limitId === old.limitId &&
    quota.availableResets === undefined &&
    old.availableResets !== undefined
  ) {
    quota.availableResets = old.availableResets;
  }
  return {
    ...snapshot,
    quota,
    quotaByLimitId: input.quotaByLimitId,
    lastUpdatedAt: input.lastUpdatedAt,
  };
}

function canMergeQuotaSnapshot(
  row: PersistedCodexAccountRow | CodexAccountRow | null | undefined,
  expectedIdentityKey: string,
): row is PersistedCodexAccountRow | CodexAccountRow {
  return Boolean(row && row.isActive === 1 && getRowIdentityKey(row) === expectedIdentityKey);
}

export class CodexAccountStore {
  static async archiveAccounts(): Promise<Archive> {
    return runSerializedCodexStoreWrite(async () => {
      await ensureFallbackRowsReconciled();
      const rows = getDb()
        .orm.select()
        .from(codexAccounts)
        .orderBy(asc(codexAccounts.sortOrder))
        .all();
      const records: Archive['records'] = [];
      for (const row of rows) {
        const auth = await decryptRowAuthFile(row);
        if (!auth) throw Error('unreadable');
        const { email, label, accountId, authMode, priority, workspace } = mapRowToRecord(row);
        records.push({
          email,
          label,
          accountId,
          authMode,
          priority: priority ?? 0,
          workspace: workspace ?? null,
          auth,
        });
      }
      return { created: Date.now(), records };
    });
  }

  static async restoreMissing(records: Archive['records']) {
    return runSerializedCodexStoreWrite(async () => {
      await ensureFallbackRowsReconciled();
      const { orm } = getDb();
      const rows: (typeof codexAccounts.$inferInsert)[] = [];
      const now = Date.now();
      for (const record of records) {
        const { email, label, accountId, authMode, priority, workspace, auth } = record;
        const encryptedAuthJson = await encrypt(JSON.stringify(auth));
        if ((await decrypt(encryptedAuthJson)) !== JSON.stringify(auth))
          throw Error('verification');
        rows.push({
          id: randomUUID(),
          email,
          label,
          accountId,
          authMode,
          priority,
          workspaceId: workspace?.id ?? null,
          workspaceTitle: workspace?.title ?? null,
          workspaceRole: workspace?.role ?? null,
          workspaceIsDefault: workspace?.isDefault ? 1 : 0,
          identityKey: getCodexIdentityKey(record),
          encryptedAuthJson,
          createdAt: now,
          updatedAt: now,
          isActive: 0,
        });
      }
      // An identity added since preview causes a unique-key conflict and rolls back the batch.
      orm.transaction((tx) => {
        const current = tx.select({ sortOrder: codexAccounts.sortOrder }).from(codexAccounts).all();
        let order = current.reduce((max, row) => Math.max(max, row.sortOrder), -1);
        for (const row of rows)
          tx.insert(codexAccounts)
            .values({ ...row, sortOrder: ++order })
            .run();
      });
      return rows.length;
    });
  }

  static async listAccounts(): Promise<CodexAccountRecord[]> {
    return runWithFallback(
      async () => {
        await ensureFallbackRowsReconciled();
        const { orm } = getDb();
        const rows = normalizeStoredRows(
          orm
            .select()
            .from(codexAccounts)
            .orderBy(asc(codexAccounts.sortOrder), asc(codexAccounts.createdAt))
            .all(),
        );

        return rows.map(mapRowToRecord);
      },
      async () => sortRows(readFallbackRows()).map(mapRowToRecord),
    );
  }

  static async getAccount(id: string): Promise<CodexAccountRecord | null> {
    return runWithFallback(
      async () => {
        await ensureFallbackRowsReconciled();
        const { orm } = getDb();
        const row = orm.select().from(codexAccounts).where(eq(codexAccounts.id, id)).get();
        return row ? mapRowToRecord(row) : null;
      },
      async () => {
        const row = readFallbackRows().find((item) => item.id === id);
        return row ? mapRowToRecord(row) : null;
      },
    );
  }

  static async getByAccountId(accountId: string): Promise<CodexAccountRecord | null> {
    return this.getByIdentityKey(getCodexIdentityKey({ accountId, workspace: null }));
  }

  static async getByIdentityKey(identityKey: string): Promise<CodexAccountRecord | null> {
    return runWithFallback(
      async () => {
        await ensureFallbackRowsReconciled();
        const { orm } = getDb();
        const rows = orm
          .select()
          .from(codexAccounts)
          .where(eq(codexAccounts.identityKey, identityKey))
          .all();
        const row = getExistingRowByIdentityKey(rows, identityKey);
        return row ? mapRowToRecord(row) : null;
      },
      async () => {
        const row = getExistingRowByIdentityKey(readFallbackRows(), identityKey);
        return row ? mapRowToRecord(row) : null;
      },
    );
  }

  static async getActiveAccount(): Promise<CodexAccountRecord | null> {
    return runWithFallback(
      async () => {
        await ensureFallbackRowsReconciled();
        const { orm } = getDb();
        const row =
          normalizeStoredRows(orm.select().from(codexAccounts).all()).find(
            (candidate) => candidate.isActive === 1,
          ) ?? null;
        return row ? mapRowToRecord(row) : null;
      },
      async () => {
        const row = readFallbackRows().find((item) => item.isActive === 1);
        return row ? mapRowToRecord(row) : null;
      },
    );
  }

  static async readAuthFile(
    id: string,
    options?: { suppressExpectedSecurityLogs?: boolean },
  ): Promise<CodexAuthFile | null> {
    return runWithFallback(
      async () => {
        await ensureFallbackRowsReconciled();
        const { orm } = getDb();
        const row = orm
          .select({ encryptedAuthJson: codexAccounts.encryptedAuthJson })
          .from(codexAccounts)
          .where(eq(codexAccounts.id, id))
          .get();

        return decryptRowAuthFile(row, options);
      },
      async () => {
        const row = readFallbackRows().find((item) => item.id === id);
        return decryptRowAuthFile(row, options);
      },
    );
  }

  static async upsertAccount(input: UpsertCodexAccountInput): Promise<CodexAccountRecord> {
    return runSerializedCodexStoreWrite(async () => {
      const identityKey = getCodexIdentityKey({
        accountId: input.accountId,
        workspace: input.workspace,
      });
      const now = Date.now();
      const operationStartedAt = now;
      const operationType = input.authOperationType ?? 'refresh';
      let beforeAuthFile: CodexAuthFile | null = null;
      let afterAuthFile: CodexAuthFile | null = null;

      try {
        const savedAccount = await runWithFallback(
          async () => {
            await ensureFallbackRowsReconciled();
            const { orm } = getDb();
            const existingRows = normalizeStoredRows(
              orm
                .select()
                .from(codexAccounts)
                .where(
                  input.existingId
                    ? or(
                        eq(codexAccounts.identityKey, identityKey),
                        eq(codexAccounts.id, input.existingId),
                      )
                    : eq(codexAccounts.identityKey, identityKey),
                )
                .all(),
            );
            const existingRow =
              (input.existingId ? existingRows.find((row) => row.id === input.existingId) : null) ??
              getExistingRowByIdentityKey(existingRows, identityKey);
            const existingAuthFile = await decryptRowAuthFile(existingRow);
            const authFileForStorage = shouldReplaceStoredCodexAuth({
              existingAuthFile,
              nextAuthFile: input.authFile,
              existingLastRefreshedAt: existingRow?.lastRefreshedAt,
              nextLastRefreshedAt: input.snapshot?.lastUpdatedAt,
            })
              ? input.authFile
              : (existingAuthFile ?? input.authFile);
            beforeAuthFile = existingAuthFile;
            afterAuthFile = authFileForStorage;
            const encryptedAuthJson = await encrypt(JSON.stringify(authFileForStorage));
            const id = existingRow?.id ?? input.existingId ?? randomUUID();
            const sortOrder = existingRow?.sortOrder ?? (await getNextSortOrder());
            const lastRefreshedAt = Math.max(
              existingRow?.lastRefreshedAt ?? 0,
              input.snapshot?.lastUpdatedAt ?? 0,
            );
            const payload: PersistedCodexAccountRow = {
              id,
              email: input.email,
              label: input.label ?? existingRow?.label ?? null,
              accountId: input.accountId,
              authMode: input.authMode,
              workspaceId: input.workspace?.id ?? null,
              workspaceTitle: input.workspace?.title ?? null,
              workspaceRole: input.workspace?.role ?? null,
              workspaceIsDefault: input.workspace?.isDefault ? 1 : 0,
              identityKey,
              encryptedAuthJson,
              priority: existingRow?.identityKey === identityKey ? (existingRow.priority ?? 0) : 0,
              ...snapshotFields(
                existingRow?.identityKey === identityKey ? existingRow : null,
                input.snapshot,
              ),
              isActive: input.makeActive ? 1 : (existingRow?.isActive ?? 0),
              sortOrder,
              createdAt: existingRow?.createdAt ?? now,
              updatedAt: now,
              lastRefreshedAt: lastRefreshedAt > 0 ? lastRefreshedAt : null,
            };

            orm.transaction((tx) => {
              if (input.makeActive) {
                tx.update(codexAccounts).set({ isActive: 0, updatedAt: now }).run();
              }

              const duplicateRows = tx
                .select()
                .from(codexAccounts)
                .where(or(eq(codexAccounts.identityKey, identityKey), eq(codexAccounts.id, id)))
                .all();

              for (const duplicateRow of duplicateRows) {
                if (duplicateRow.id === existingRow?.id || duplicateRow.id === id) {
                  continue;
                }

                tx.delete(codexAccounts).where(eq(codexAccounts.id, duplicateRow.id)).run();
              }

              const savedId = existingRow?.id ?? id;
              const hasExistingTarget = duplicateRows.some((row) => row.id === savedId);
              if (hasExistingTarget) {
                tx.update(codexAccounts).set(payload).where(eq(codexAccounts.id, savedId)).run();
              } else {
                tx.insert(codexAccounts).values(payload).run();
              }
            });

            const account = orm.select().from(codexAccounts).where(eq(codexAccounts.id, id)).get();
            if (!account) {
              throw new Error('Failed to load saved Codex account');
            }

            return mapRowToRecord(account);
          },
          async () => {
            const rows = readFallbackRows();
            const existingRow =
              rows.find((row) => row.id === input.existingId) ??
              getExistingRowByIdentityKey(rows, identityKey);
            const id = existingRow?.id ?? input.existingId ?? randomUUID();
            const sortOrder = existingRow?.sortOrder ?? getNextSortOrderFromRows(rows);
            const existingAuthFile = await decryptRowAuthFile(existingRow);
            const authFileForStorage = shouldReplaceStoredCodexAuth({
              existingAuthFile,
              nextAuthFile: input.authFile,
              existingLastRefreshedAt: existingRow?.lastRefreshedAt,
              nextLastRefreshedAt: input.snapshot?.lastUpdatedAt,
            })
              ? input.authFile
              : (existingAuthFile ?? input.authFile);
            beforeAuthFile = existingAuthFile;
            afterAuthFile = authFileForStorage;
            const encryptedAuthJson = await encrypt(JSON.stringify(authFileForStorage));
            const lastRefreshedAt = Math.max(
              existingRow?.lastRefreshedAt ?? 0,
              input.snapshot?.lastUpdatedAt ?? 0,
            );

            if (input.makeActive) {
              for (const row of rows) {
                row.isActive = 0;
                row.updatedAt = now;
              }
            }

            const nextRow: PersistedCodexAccountRow = {
              id,
              email: input.email,
              label: input.label ?? existingRow?.label ?? null,
              accountId: input.accountId,
              authMode: input.authMode,
              workspaceId: input.workspace?.id ?? null,
              workspaceTitle: input.workspace?.title ?? null,
              workspaceRole: input.workspace?.role ?? null,
              workspaceIsDefault: input.workspace?.isDefault ? 1 : 0,
              identityKey,
              encryptedAuthJson,
              priority: existingRow?.identityKey === identityKey ? (existingRow.priority ?? 0) : 0,
              ...snapshotFields(
                existingRow?.identityKey === identityKey ? existingRow : null,
                input.snapshot,
              ),
              isActive: input.makeActive ? 1 : (existingRow?.isActive ?? 0),
              sortOrder,
              createdAt: existingRow?.createdAt ?? now,
              updatedAt: now,
              lastRefreshedAt: lastRefreshedAt > 0 ? lastRefreshedAt : null,
            };

            const nextRows = rows
              .filter((row) => row.id !== id && getRowIdentityKey(row) !== identityKey)
              .concat(nextRow);

            writeFallbackRows(nextRows);
            return mapRowToRecord(nextRow);
          },
        );

        recordCodexAuthOperation({
          operationType,
          outcome: 'success',
          accountId: savedAccount.accountId,
          identityKey,
          beforeAuthFile,
          afterAuthFile,
          startedAt: operationStartedAt,
          rollbackAvailable: input.rollbackAvailable,
          reason: input.authOperationReason,
        });
        historyStore.record(savedAccount.id, savedAccount.snapshot);
        return savedAccount;
      } catch (error) {
        recordCodexAuthOperation({
          operationType,
          outcome: 'failure',
          accountId: input.accountId,
          identityKey,
          beforeAuthFile,
          afterAuthFile,
          startedAt: operationStartedAt,
          rollbackAvailable: input.rollbackAvailable,
          reason: input.authOperationReason,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    });
  }

  static async updateSnapshot(
    id: string,
    snapshot: CodexAccountSnapshot | null,
    journal?: { reason?: string | null; errorMessage?: string | null },
  ): Promise<void> {
    return runSerializedCodexStoreWrite(() =>
      runWithFallback(
        async () => {
          await ensureFallbackRowsReconciled();
          const { orm } = getDb();
          const row = orm.select().from(codexAccounts).where(eq(codexAccounts.id, id)).get();
          orm
            .update(codexAccounts)
            .set({
              ...snapshotFields(row, snapshot),
              lastRefreshedAt: snapshot?.lastUpdatedAt ?? null,
              updatedAt: Date.now(),
            })
            .where(eq(codexAccounts.id, id))
            .run();
          if (row) historyStore.record(id, snapshot);
          recordCodexAuthOperation({
            operationType: 'snapshot_update',
            accountId: row?.accountId ?? null,
            identityKey: row ? getRowIdentityKey(row) : null,
            sessionState: snapshot?.session.state ?? null,
            reason: journal?.reason,
            errorMessage: journal?.errorMessage,
          });
        },
        async () => {
          const now = Date.now();
          const rows = readFallbackRows();
          const targetRow = rows.find((row) => row.id === id) ?? null;
          const nextRows = rows.map((row) =>
            row.id === id
              ? {
                  ...row,
                  ...snapshotFields(row, snapshot),
                  lastRefreshedAt: snapshot?.lastUpdatedAt ?? null,
                  updatedAt: now,
                }
              : row,
          );
          writeFallbackRows(nextRows);
          if (targetRow) historyStore.record(id, snapshot);
          recordCodexAuthOperation({
            operationType: 'snapshot_update',
            accountId: targetRow?.accountId ?? null,
            identityKey: targetRow ? getRowIdentityKey(targetRow) : null,
            sessionState: snapshot?.session.state ?? null,
            reason: journal?.reason,
            errorMessage: journal?.errorMessage,
          });
        },
      ),
    );
  }

  static async updateQuotaSnapshot(
    input: UpdateCodexQuotaSnapshotInput,
  ): Promise<CodexAccountRecord | null> {
    return runSerializedCodexStoreWrite(() =>
      runWithFallback(
        async () => {
          await ensureFallbackRowsReconciled();
          const { orm } = getDb();
          const row = orm.select().from(codexAccounts).where(eq(codexAccounts.id, input.id)).get();
          if (!canMergeQuotaSnapshot(row, input.expectedIdentityKey)) {
            return null;
          }

          const nextSnapshot = mergeQuotaIntoSnapshot(parseSnapshot(row.snapshotJson), input);
          if (!nextSnapshot) {
            return null;
          }

          const now = Date.now();
          const fields = snapshotFields(row, nextSnapshot);
          orm
            .update(codexAccounts)
            .set({
              ...fields,
              updatedAt: now,
            })
            .where(eq(codexAccounts.id, input.id))
            .run();

          historyStore.record(input.id, nextSnapshot);
          return mapRowToRecord({
            ...row,
            ...fields,
            updatedAt: now,
          });
        },
        async () => {
          const now = Date.now();
          let updatedRow: PersistedCodexAccountRow | null = null;
          const nextRows = readFallbackRows().map((row) => {
            if (row.id !== input.id || !canMergeQuotaSnapshot(row, input.expectedIdentityKey)) {
              return row;
            }

            const nextSnapshot = mergeQuotaIntoSnapshot(parseSnapshot(row.snapshotJson), input);
            if (!nextSnapshot) {
              return row;
            }

            updatedRow = {
              ...row,
              ...snapshotFields(row, nextSnapshot),
              updatedAt: now,
            };
            return updatedRow;
          });
          if (!updatedRow) {
            return null;
          }

          writeFallbackRows(nextRows);
          const saved = mapRowToRecord(updatedRow);
          historyStore.record(input.id, saved.snapshot);
          return saved;
        },
      ),
    );
  }

  static async updateMetadata(
    id: string,
    updates: Partial<Pick<CodexAccountRecord, 'email' | 'label' | 'authMode' | 'priority'>>,
  ): Promise<void> {
    return runSerializedCodexStoreWrite(() =>
      runWithFallback(
        async () => {
          const payload: Record<string, string | number | null> = {
            updatedAt: Date.now(),
          };

          if (updates.priority !== undefined) payload.priority = updates.priority;

          if ('email' in updates) {
            payload.email = updates.email ?? null;
          }

          if ('label' in updates) {
            payload.label = updates.label ?? null;
          }

          if ('authMode' in updates) {
            payload.authMode = updates.authMode ?? null;
          }

          await ensureFallbackRowsReconciled();
          const { orm } = getDb();
          orm.update(codexAccounts).set(payload).where(eq(codexAccounts.id, id)).run();
        },
        async () => {
          const now = Date.now();
          const nextRows = readFallbackRows().map((row) => {
            if (row.id !== id) {
              return row;
            }

            return {
              ...row,
              priority: updates.priority ?? row.priority ?? 0,
              email: 'email' in updates ? (updates.email ?? null) : row.email,
              label: 'label' in updates ? (updates.label ?? null) : row.label,
              authMode: 'authMode' in updates ? (updates.authMode ?? null) : row.authMode,
              updatedAt: now,
            };
          });

          writeFallbackRows(nextRows);
        },
      ),
    );
  }

  static async setActive(id: string, journal?: Partial<CodexAuthJournalContext>): Promise<void> {
    return runSerializedCodexStoreWrite(async () => {
      const startedAt = Date.now();
      let accountId: string | null = null;
      let identityKey: string | null = null;
      let authFile: CodexAuthFile | null = null;

      try {
        await runWithFallback(
          async () => {
            await ensureFallbackRowsReconciled();
            const { orm } = getDb();
            const targetRow = orm
              .select()
              .from(codexAccounts)
              .where(eq(codexAccounts.id, id))
              .get();
            if (targetRow) {
              accountId = targetRow.accountId;
              identityKey = getRowIdentityKey(targetRow);
              authFile = await decryptRowAuthFileForJournal(targetRow);
            }
            const now = Date.now();
            orm.transaction((tx) => {
              tx.update(codexAccounts).set({ isActive: 0, updatedAt: now }).run();
              tx.update(codexAccounts)
                .set({ isActive: 1, updatedAt: now })
                .where(eq(codexAccounts.id, id))
                .run();
            });
          },
          async () => {
            const now = Date.now();
            const rows = readFallbackRows();
            const targetRow = rows.find((row) => row.id === id) ?? null;
            if (targetRow) {
              accountId = targetRow.accountId;
              identityKey = getRowIdentityKey(targetRow);
              authFile = await decryptRowAuthFileForJournal(targetRow);
            }
            const nextRows = rows.map((row) => ({
              ...row,
              isActive: row.id === id ? 1 : 0,
              updatedAt: now,
            }));
            writeFallbackRows(nextRows);
          },
        );

        recordCodexAuthOperation({
          operationId: journal?.operationId,
          operationType: journal?.operationType ?? 'activate',
          outcome: 'success',
          accountId,
          identityKey,
          beforeAuthFile: authFile,
          afterAuthFile: authFile,
          startedAt,
          rollbackAvailable: journal?.rollbackAvailable,
          rollbackResult: journal?.rollbackResult,
          reason: journal?.reason,
        });
      } catch (error) {
        recordCodexAuthOperation({
          operationId: journal?.operationId,
          operationType: journal?.operationType ?? 'activate',
          outcome: 'failure',
          accountId,
          identityKey,
          beforeAuthFile: authFile,
          afterAuthFile: authFile,
          startedAt,
          rollbackAvailable: journal?.rollbackAvailable,
          rollbackResult: journal?.rollbackResult,
          reason: journal?.reason,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    });
  }

  static async setActiveIfCurrentMatches(
    id: string,
    expectedCurrentActiveId: string | null,
    journal?: Partial<CodexAuthJournalContext>,
  ): Promise<void> {
    return runSerializedCodexStoreWrite(async () => {
      const startedAt = Date.now();
      let accountId: string | null = null;
      let identityKey: string | null = null;
      let authFile: CodexAuthFile | null = null;

      try {
        await runWithFallback(
          async () => {
            await ensureFallbackRowsReconciled();
            const { orm } = getDb();
            const rows = normalizeStoredRows(orm.select().from(codexAccounts).all());
            const targetRow = rows.find((row) => row.id === id) ?? null;
            if (!targetRow) {
              throw new Error(`Codex account not found: ${id}`);
            }
            accountId = targetRow.accountId;
            identityKey = getRowIdentityKey(targetRow);
            authFile = await decryptRowAuthFileForJournal(targetRow);

            const currentActiveId = rows.find((row) => row.isActive === 1)?.id ?? null;
            if (currentActiveId !== expectedCurrentActiveId) {
              throw new Error('CODEX_ACTIVE_ACCOUNT_COMPARE_AND_SET_FAILED');
            }

            const now = Date.now();
            orm.transaction((tx) => {
              const transactionRows = normalizeStoredRows(tx.select().from(codexAccounts).all());
              const transactionActiveId =
                transactionRows.find((row) => row.isActive === 1)?.id ?? null;
              if (transactionActiveId !== expectedCurrentActiveId) {
                throw new Error('CODEX_ACTIVE_ACCOUNT_COMPARE_AND_SET_FAILED');
              }

              tx.update(codexAccounts).set({ isActive: 0, updatedAt: now }).run();
              tx.update(codexAccounts)
                .set({ isActive: 1, updatedAt: now })
                .where(eq(codexAccounts.id, id))
                .run();
            });
          },
          async () => {
            const now = Date.now();
            const rows = readFallbackRows();
            const targetRow = rows.find((row) => row.id === id) ?? null;
            if (!targetRow) {
              throw new Error(`Codex account not found: ${id}`);
            }
            accountId = targetRow.accountId;
            identityKey = getRowIdentityKey(targetRow);
            authFile = await decryptRowAuthFileForJournal(targetRow);

            const currentActiveId = rows.find((row) => row.isActive === 1)?.id ?? null;
            if (currentActiveId !== expectedCurrentActiveId) {
              throw new Error('CODEX_ACTIVE_ACCOUNT_COMPARE_AND_SET_FAILED');
            }

            const nextRows = rows.map((row) => ({
              ...row,
              isActive: row.id === id ? 1 : 0,
              updatedAt: now,
            }));
            writeFallbackRows(nextRows);
          },
        );

        recordCodexAuthOperation({
          operationId: journal?.operationId,
          operationType: journal?.operationType ?? 'activate',
          outcome: 'success',
          accountId,
          identityKey,
          beforeAuthFile: authFile,
          afterAuthFile: authFile,
          startedAt,
          rollbackAvailable: journal?.rollbackAvailable,
          rollbackResult: journal?.rollbackResult,
          reason: journal?.reason,
        });
      } catch (error) {
        recordCodexAuthOperation({
          operationId: journal?.operationId,
          operationType: journal?.operationType ?? 'activate',
          outcome: 'failure',
          accountId,
          identityKey,
          beforeAuthFile: authFile,
          afterAuthFile: authFile,
          startedAt,
          rollbackAvailable: journal?.rollbackAvailable,
          rollbackResult: journal?.rollbackResult,
          reason: journal?.reason,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    });
  }

  static async removeAccount(
    id: string,
    journal?: Partial<CodexAuthJournalContext>,
  ): Promise<void> {
    return runSerializedCodexStoreWrite(async () => {
      const startedAt = Date.now();
      let accountId: string | null = null;
      let identityKey: string | null = null;
      let authFile: CodexAuthFile | null = null;

      try {
        await runWithFallback(
          async () => {
            await ensureFallbackRowsReconciled();
            const { orm } = getDb();
            const targetRow = orm
              .select()
              .from(codexAccounts)
              .where(eq(codexAccounts.id, id))
              .get();
            if (targetRow) {
              accountId = targetRow.accountId;
              identityKey = getRowIdentityKey(targetRow);
              authFile = await decryptRowAuthFileForJournal(targetRow);
            }
            orm.transaction((tx) => {
              const activeRow =
                normalizeStoredRows(tx.select().from(codexAccounts).all()).find(
                  (candidate) => candidate.isActive === 1,
                ) ?? null;
              if (activeRow?.id === id) {
                throw new Error('ACTIVE_CODEX_ACCOUNT_DELETE_BLOCKED');
              }

              tx.delete(codexAccounts).where(eq(codexAccounts.id, id)).run();
            });
          },
          async () => {
            const rows = readFallbackRows();
            const targetRow = rows.find((row) => row.id === id) ?? null;
            if (targetRow) {
              accountId = targetRow.accountId;
              identityKey = getRowIdentityKey(targetRow);
              authFile = await decryptRowAuthFileForJournal(targetRow);
            }
            const activeRow = rows.find((row) => row.isActive === 1) ?? null;
            if (activeRow?.id === id) {
              throw new Error('ACTIVE_CODEX_ACCOUNT_DELETE_BLOCKED');
            }

            writeFallbackRows(rows.filter((row) => row.id !== id));
          },
        );

        historyStore.forget(id);
        recordCodexAuthOperation({
          operationId: journal?.operationId,
          operationType: journal?.operationType ?? 'delete',
          outcome: 'success',
          accountId,
          identityKey,
          beforeAuthFile: authFile,
          afterAuthFile: null,
          startedAt,
          rollbackAvailable: journal?.rollbackAvailable,
          rollbackResult: journal?.rollbackResult,
          reason: journal?.reason,
        });
      } catch (error) {
        recordCodexAuthOperation({
          operationId: journal?.operationId,
          operationType: journal?.operationType ?? 'delete',
          outcome: 'failure',
          accountId,
          identityKey,
          beforeAuthFile: authFile,
          afterAuthFile: null,
          startedAt,
          rollbackAvailable: journal?.rollbackAvailable,
          rollbackResult: journal?.rollbackResult,
          reason: journal?.reason,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    });
  }

  static async replaceAuthFile(
    id: string,
    authFile: CodexAuthFile,
    journal?: Partial<CodexAuthJournalContext>,
  ): Promise<void> {
    return runSerializedCodexStoreWrite(async () => {
      const startedAt = Date.now();
      let accountId: string | null = null;
      let identityKey: string | null = null;
      let beforeAuthFile: CodexAuthFile | null = null;
      let didReplace = false;

      try {
        await runWithFallback(
          async () => {
            await ensureFallbackRowsReconciled();
            const { orm } = getDb();
            const row = orm.select().from(codexAccounts).where(eq(codexAccounts.id, id)).get();
            if (!row) {
              throw new Error(`Codex account not found: ${id}`);
            }
            accountId = row.accountId;
            identityKey = getRowIdentityKey(row);
            beforeAuthFile = await decryptRowAuthFile(row);
            if (
              !shouldReplaceStoredCodexAuth({
                existingAuthFile: beforeAuthFile,
                nextAuthFile: authFile,
                existingLastRefreshedAt: row.lastRefreshedAt,
                nextLastRefreshedAt: null,
              })
            ) {
              return;
            }

            didReplace = true;
            orm
              .update(codexAccounts)
              .set({
                encryptedAuthJson: await encrypt(JSON.stringify(authFile)),
                updatedAt: Date.now(),
              })
              .where(eq(codexAccounts.id, id))
              .run();
          },
          async () => {
            const now = Date.now();
            const rows = readFallbackRows();
            const targetRow = rows.find((row) => row.id === id);
            if (!targetRow) {
              throw new Error(`Codex account not found: ${id}`);
            }
            accountId = targetRow.accountId;
            identityKey = getRowIdentityKey(targetRow);
            beforeAuthFile = await decryptRowAuthFile(targetRow);
            if (
              !shouldReplaceStoredCodexAuth({
                existingAuthFile: beforeAuthFile,
                nextAuthFile: authFile,
                existingLastRefreshedAt: targetRow.lastRefreshedAt,
                nextLastRefreshedAt: null,
              })
            ) {
              return;
            }

            didReplace = true;
            const encryptedAuthJson = await encrypt(JSON.stringify(authFile));
            const nextRows = rows.map((row) =>
              row.id === id
                ? {
                    ...row,
                    encryptedAuthJson,
                    updatedAt: now,
                  }
                : row,
            );

            writeFallbackRows(nextRows);
          },
        );

        if (didReplace) {
          recordCodexAuthOperation({
            operationId: journal?.operationId,
            operationType: journal?.operationType ?? 'refresh',
            outcome: 'success',
            accountId,
            identityKey,
            beforeAuthFile,
            afterAuthFile: authFile,
            startedAt,
            rollbackAvailable: journal?.rollbackAvailable,
            rollbackResult: journal?.rollbackResult,
            reason: journal?.reason,
          });
        }
      } catch (error) {
        recordCodexAuthOperation({
          operationId: journal?.operationId,
          operationType: journal?.operationType ?? 'refresh',
          outcome: 'failure',
          accountId,
          identityKey,
          beforeAuthFile,
          afterAuthFile: authFile,
          startedAt,
          rollbackAvailable: journal?.rollbackAvailable,
          rollbackResult: journal?.rollbackResult,
          reason: journal?.reason,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    });
  }
}
