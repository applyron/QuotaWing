import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encrypt } from '../../utils/security';
import type { CodexAccountSnapshot } from '../../codex/types';

const { mockGetCodexDbConnection, mockIsCodexStorageUnavailableError } = vi.hoisted(() => ({
  mockGetCodexDbConnection: vi.fn(),
  mockIsCodexStorageUnavailableError: vi.fn(),
}));

vi.mock('../../utils/paths', () => ({
  getCodexAccountsFallbackPath: () =>
    path.join(process.env.QUOTAWING_CODEX_STORE_TEST_DIR ?? os.tmpdir(), 'codex-accounts.json'),
}));

vi.mock('../../codex/codexStore/storage', () => ({
  getCodexDbConnection: mockGetCodexDbConnection,
  isCodexStorageUnavailableError: mockIsCodexStorageUnavailableError,
}));

vi.mock('../../utils/security', () => ({
  decrypt: vi.fn(async (value: string) => value),
  encrypt: vi.fn(async (value: string) => `encrypted:${value}`),
}));

vi.mock('../../utils/logger', () => ({
  logger: {
    warn: vi.fn(),
  },
}));

type PersistedCodexAccountRow = {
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
  priority: number;
  lastQuotaDropAt: number | null;
  isActive: number;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  lastRefreshedAt: number | null;
};

let tempDir: string;

function fallbackPath(): string {
  return path.join(tempDir, 'codex-accounts.json');
}

function fallbackBackupPath(): string {
  return `${fallbackPath()}.bak`;
}

function createRow(
  id: string,
  overrides: Partial<PersistedCodexAccountRow> = {},
): PersistedCodexAccountRow {
  const now = 1_700_000_000_000;
  const accountId = overrides.accountId ?? `acct_${id}`;

  return {
    id,
    email: `${id}@example.com`,
    label: null,
    accountId,
    authMode: 'chatgpt',
    workspaceId: null,
    workspaceTitle: null,
    workspaceRole: null,
    workspaceIsDefault: 0,
    identityKey: accountId,
    encryptedAuthJson: 'encrypted-auth-json',
    snapshotJson: null,
    priority: 0,
    lastQuotaDropAt: null,
    isActive: 0,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    lastRefreshedAt: null,
    ...overrides,
  };
}

function writeFallbackRows(rows: PersistedCodexAccountRow[]): void {
  fs.writeFileSync(fallbackPath(), JSON.stringify(rows, null, 2), 'utf8');
}

function readFallbackRows(): PersistedCodexAccountRow[] {
  return JSON.parse(fs.readFileSync(fallbackPath(), 'utf8')) as PersistedCodexAccountRow[];
}

function readFallbackBackupRows(): PersistedCodexAccountRow[] {
  return JSON.parse(fs.readFileSync(fallbackBackupPath(), 'utf8')) as PersistedCodexAccountRow[];
}

function createSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    session: {
      state: 'ready',
      accountType: 'chatgpt',
      authMode: 'chatgpt',
      email: 'local@example.com',
      planType: 'plus',
      requiresOpenaiAuth: false,
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt: 100,
    },
    quota: {
      limitId: 'old-limit',
      limitName: null,
      planType: 'plus',
      primary: {
        usedPercent: 80,
        resetsAt: null,
        windowDurationMins: 300,
      },
      secondary: null,
      credits: null,
    },
    quotaByLimitId: null,
    lastUpdatedAt: 100,
    ...overrides,
  };
}

describe('CodexAccountStore local-only davranışı', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-store-'));
    process.env.QUOTAWING_CODEX_STORE_TEST_DIR = tempDir;
    mockGetCodexDbConnection.mockImplementation(() => {
      throw new Error('better-sqlite3 unavailable');
    });
    mockIsCodexStorageUnavailableError.mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete process.env.QUOTAWING_CODEX_STORE_TEST_DIR;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('bağımsız eşzamanlı auth yazımlarında iki hesabı da kaybetmeden saklar', async () => {
    let releaseFirst!: () => void;
    let notifyFirst!: () => void;
    const paused = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      notifyFirst = resolve;
    });
    vi.mocked(encrypt).mockImplementationOnce(async (value) => {
      notifyFirst();
      await paused;
      return `encrypted:${value}`;
    });
    const { CodexAccountStore } = await import('../../codex/codexAccountStore');
    const save = (id: string) =>
      CodexAccountStore.upsertAccount({
        accountId: id,
        email: `${id}@example.com`,
        authMode: 'chatgpt',
        workspace: null,
        authFile: {
          auth_mode: null,
          OPENAI_API_KEY: null,
          last_refresh: null,
          tokens: { account_id: id, id_token: '', access_token: '', refresh_token: '' },
        },
        snapshot: null,
        makeActive: true,
      });
    const first = save('first');
    await entered;
    const second = save('second');
    try {
      // Exercise a real independent store read while the first encryption is paused.
      await CodexAccountStore.listAccounts();
    } finally {
      releaseFirst();
    }
    await Promise.all([first, second]);
    const rows = readFallbackRows();
    expect(rows.map((row) => row.accountId).sort()).toEqual(['first', 'second']);
    expect(rows.filter((row) => row.isActive).map((row) => row.accountId)).toEqual(['second']);
    expect(rows.find((row) => row.accountId === 'second')?.encryptedAuthJson).toBe(
      'encrypted:' +
        JSON.stringify({
          auth_mode: null,
          OPENAI_API_KEY: null,
          last_refresh: null,
          tokens: { account_id: 'second', id_token: '', access_token: '', refresh_token: '' },
        }),
    );
  });

  it('başarısız şifreleme sonrasında sıradaki yazımı güvenle tamamlar', async () => {
    vi.mocked(encrypt).mockRejectedValueOnce(new Error('ENCRYPT_FAILED'));
    const { CodexAccountStore } = await import('../../codex/codexAccountStore');
    const save = (id: string) =>
      CodexAccountStore.upsertAccount({
        accountId: id,
        email: null,
        authMode: 'chatgpt',
        workspace: null,
        authFile: {
          auth_mode: null,
          OPENAI_API_KEY: null,
          last_refresh: null,
          tokens: { account_id: id, id_token: '', access_token: '', refresh_token: '' },
        },
        snapshot: null,
        makeActive: false,
      });
    await expect(save('failed')).rejects.toThrow('ENCRYPT_FAILED');
    await save('next');
    expect(readFallbackRows().map((row) => row.accountId)).toEqual(['next']);
  });

  it('hesap listesini local fallback store üzerinden okur', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local',
        identityKey: 'acct_local',
        isActive: 1,
      }),
    ]);

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    const accounts = await CodexAccountStore.listAccounts();

    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      id: 'local-1',
      accountId: 'acct_local',
      isActive: true,
    });
  });

  it('boş depoyu okurken dosya oluşturmaz', async () => {
    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await expect(CodexAccountStore.listAccounts()).resolves.toEqual([]);
    expect(fs.existsSync(fallbackPath())).toBe(false);
    expect(fs.existsSync(fallbackBackupPath())).toBe(false);
  });

  it('aktif hesabı local fallback store içinde değiştirir', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
        sortOrder: 0,
      }),
      createRow('local-2', {
        accountId: 'acct_local_2',
        identityKey: 'acct_local_2',
        isActive: 0,
        sortOrder: 1,
      }),
    ]);

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await CodexAccountStore.setActive('local-2');

    const rows = readFallbackRows();
    expect(rows.find((row) => row.id === 'local-1')?.isActive).toBe(0);
    expect(rows.find((row) => row.id === 'local-2')?.isActive).toBe(1);
  });

  it('updateSnapshot bir requires_login geçişini reason/errorMessage ile jurnale yazar', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
      }),
    ]);

    const mockRecordCodexAuthOperation = vi.fn();
    vi.doMock('../../codex/codexAuthOperationJournal', () => ({
      recordCodexAuthOperation: mockRecordCodexAuthOperation,
    }));

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');
    const requiresLoginSnapshot = createSnapshot({
      session: { ...createSnapshot().session, state: 'requires_login' },
    }) as CodexAccountSnapshot;

    await CodexAccountStore.updateSnapshot('local-1', requiresLoginSnapshot, {
      reason: 'quarantine_after_refresh_error',
      errorMessage: 'token_revoked',
    });

    expect(mockRecordCodexAuthOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        operationType: 'snapshot_update',
        accountId: 'acct_local_1',
        sessionState: 'requires_login',
        reason: 'quarantine_after_refresh_error',
        errorMessage: 'token_revoked',
      }),
    );
  });

  it('aktif hesap beklenen değerle eşleşirse compare-and-set ile aktifliği değiştirir', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
        sortOrder: 0,
      }),
      createRow('local-2', {
        accountId: 'acct_local_2',
        identityKey: 'acct_local_2',
        isActive: 0,
        sortOrder: 1,
      }),
    ]);

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await CodexAccountStore.setActiveIfCurrentMatches('local-2', 'local-1');

    const rows = readFallbackRows();
    expect(rows.find((row) => row.id === 'local-1')?.isActive).toBe(0);
    expect(rows.find((row) => row.id === 'local-2')?.isActive).toBe(1);
  });

  it('aktif hesap beklenen değerle eşleşmezse compare-and-set değişiklik yapmaz', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
        sortOrder: 0,
      }),
      createRow('local-2', {
        accountId: 'acct_local_2',
        identityKey: 'acct_local_2',
        isActive: 0,
        sortOrder: 1,
      }),
    ]);

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await expect(
      CodexAccountStore.setActiveIfCurrentMatches('local-2', 'stale-active'),
    ).rejects.toThrow('CODEX_ACTIVE_ACCOUNT_COMPARE_AND_SET_FAILED');

    const rows = readFallbackRows();
    expect(rows.find((row) => row.id === 'local-1')?.isActive).toBe(1);
    expect(rows.find((row) => row.id === 'local-2')?.isActive).toBe(0);
  });

  it('fallback write temp path, 0600 mode, fsync ve rename ile atomik yazım yapar', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
        sortOrder: 0,
      }),
      createRow('local-2', {
        accountId: 'acct_local_2',
        identityKey: 'acct_local_2',
        isActive: 0,
        sortOrder: 1,
      }),
    ]);
    const openSpy = vi.spyOn(fs, 'openSync');
    const fsyncSpy = vi.spyOn(fs, 'fsyncSync');
    const renameSpy = vi.spyOn(fs, 'renameSync');

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await CodexAccountStore.setActive('local-2');

    const primaryRename = renameSpy.mock.calls.find(
      ([, targetPath]) => String(targetPath) === fallbackPath(),
    );
    const backupRename = renameSpy.mock.calls.find(
      ([, targetPath]) => String(targetPath) === fallbackBackupPath(),
    );
    expect(primaryRename).toBeTruthy();
    expect(backupRename).toBeTruthy();
    const primaryTempPath = String(primaryRename?.[0]);
    expect(primaryTempPath.startsWith(`${fallbackPath()}.tmp.${process.pid}.`)).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(primaryTempPath, 'w', 0o600);
    expect(fsyncSpy).toHaveBeenCalled();
    if (process.platform !== 'win32') {
      expect(fs.statSync(fallbackPath()).mode & 0o777).toBe(0o600);
      expect(fs.statSync(fallbackBackupPath()).mode & 0o777).toBe(0o600);
    }
  });

  it('fallback write hata verirse temp dosyayı temizler', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
        sortOrder: 0,
      }),
      createRow('local-2', {
        accountId: 'acct_local_2',
        identityKey: 'acct_local_2',
        isActive: 0,
        sortOrder: 1,
      }),
    ]);
    const originalRenameSync = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((sourcePath, targetPath) => {
      if (String(targetPath) === fallbackPath()) {
        throw new Error('rename failed');
      }

      return originalRenameSync(sourcePath, targetPath);
    });
    const rmSpy = vi.spyOn(fs, 'rmSync');

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await expect(CodexAccountStore.setActive('local-2')).rejects.toThrow('rename failed');
    const cleanupCall = rmSpy.mock.calls.find(([targetPath]) =>
      String(targetPath).startsWith(`${fallbackPath()}.tmp.${process.pid}.`),
    );
    expect(cleanupCall).toBeTruthy();
    expect(fs.existsSync(String(cleanupCall?.[0]))).toBe(false);
  });

  it('başarılı fallback write sonrası backup aynı normalized payloadı içerir', async () => {
    writeFallbackRows([
      createRow('local-2', {
        accountId: 'acct_local_2',
        identityKey: 'acct_local_2',
        isActive: 0,
        sortOrder: 1,
      }),
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
        sortOrder: 0,
      }),
    ]);

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await CodexAccountStore.setActive('local-2');

    expect(readFallbackBackupRows()).toEqual(readFallbackRows());
  });

  it('backup yazımı hata verirse ana fallback mutasyon başarılı kalır', async () => {
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local_1',
        identityKey: 'acct_local_1',
        isActive: 1,
        sortOrder: 0,
      }),
      createRow('local-2', {
        accountId: 'acct_local_2',
        identityKey: 'acct_local_2',
        isActive: 0,
        sortOrder: 1,
      }),
    ]);
    const originalRenameSync = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((sourcePath, targetPath) => {
      if (String(targetPath) === fallbackBackupPath()) {
        throw new Error('backup rename failed');
      }

      return originalRenameSync(sourcePath, targetPath);
    });

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await expect(CodexAccountStore.setActive('local-2')).resolves.toBeUndefined();
    const rows = readFallbackRows();
    expect(rows.find((row) => row.id === 'local-1')?.isActive).toBe(0);
    expect(rows.find((row) => row.id === 'local-2')?.isActive).toBe(1);
  });

  it('primary JSON bozuksa sağlam backuptan okur ve primary dosyayı self-heal eder', async () => {
    const backupRows = [
      createRow('local-1', {
        accountId: 'acct_local',
        identityKey: 'acct_local',
        isActive: 1,
      }),
    ];
    fs.writeFileSync(fallbackPath(), '{broken', 'utf8');
    fs.writeFileSync(fallbackBackupPath(), JSON.stringify(backupRows, null, 2), 'utf8');

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    const accounts = await CodexAccountStore.listAccounts();

    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.id).toBe('local-1');
    expect(readFallbackRows()).toEqual(backupRows);
  });

  it('iki JSON kopyası da bozuksa boş sayıp üzerine yazmaz', async () => {
    fs.writeFileSync(fallbackPath(), '{broken-primary', 'utf8');
    fs.writeFileSync(fallbackBackupPath(), '{broken-backup', 'utf8');

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    await expect(CodexAccountStore.listAccounts()).rejects.toThrow(
      'CODEX_FALLBACK_RECOVERY_UNAVAILABLE',
    );
    expect(fs.readFileSync(fallbackPath(), 'utf8')).toBe('{broken-primary');
    expect(fs.readFileSync(fallbackBackupPath(), 'utf8')).toBe('{broken-backup');
  });

  it('DB reconciliation sonrası primary ve backup fallback dosyalarını birlikte temizler', async () => {
    const persistedRows: PersistedCodexAccountRow[] = [];
    const fallbackRows = [
      createRow('local-1', {
        accountId: 'acct_local',
        identityKey: 'acct_local',
        isActive: 1,
      }),
    ];
    writeFallbackRows(fallbackRows);
    fs.writeFileSync(fallbackBackupPath(), JSON.stringify(fallbackRows, null, 2), 'utf8');
    const createSelectResult = () => ({
      all: vi.fn(() => persistedRows),
      orderBy: vi.fn(() => ({
        all: vi.fn(() => persistedRows),
      })),
    });
    const orm = {
      select: vi.fn(() => ({
        from: vi.fn(() => createSelectResult()),
      })),
      transaction: vi.fn((callback: (tx: unknown) => void) => {
        callback({
          delete: vi.fn(() => ({
            run: vi.fn(() => {
              persistedRows.splice(0, persistedRows.length);
            }),
          })),
          insert: vi.fn(() => ({
            values: vi.fn((rows: PersistedCodexAccountRow[]) => ({
              run: vi.fn(() => {
                persistedRows.push(...rows);
              }),
            })),
          })),
        });
      }),
    };
    mockGetCodexDbConnection.mockReturnValue({ orm });

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    const accounts = await CodexAccountStore.listAccounts();

    expect(accounts).toHaveLength(1);
    expect(fs.existsSync(fallbackPath())).toBe(false);
    expect(fs.existsSync(fallbackBackupPath())).toBe(false);
  });

  it('keeps priority and the latest observed drop in fallback storage', async () => {
    const { CodexAccountStore } = await import('../../codex/codexAccountStore');
    const snapshot = createSnapshot() as CodexAccountSnapshot;
    snapshot.quota!.primary!.resetsAt = 5000;
    writeFallbackRows([createRow('fallback', { snapshotJson: JSON.stringify(snapshot) })]);
    await CodexAccountStore.updateMetadata('fallback', { priority: -1 });
    snapshot.quota!.primary!.usedPercent = 85;
    await CodexAccountStore.updateSnapshot('fallback', { ...snapshot, lastUpdatedAt: 200 });
    await CodexAccountStore.updateSnapshot('fallback', { ...snapshot, lastUpdatedAt: 300 });
    expect(await CodexAccountStore.getAccount('fallback')).toMatchObject({
      priority: -1,
      lastQuotaDropAt: 200,
    });
  });

  it('quota-only merge fallback store içinde sadece quota alanlarını günceller', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-31T15:00:00.000Z'));
    const snapshot = createSnapshot();
    writeFallbackRows([
      createRow('local-1', {
        accountId: 'acct_local',
        identityKey: 'acct_local',
        isActive: 1,
        snapshotJson: JSON.stringify(snapshot),
        lastRefreshedAt: 123,
      }),
    ]);

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    const result = await CodexAccountStore.updateQuotaSnapshot({
      id: 'local-1',
      expectedIdentityKey: 'acct_local',
      quota: {
        limitId: 'new-limit',
        limitName: null,
        planType: 'plus',
        primary: {
          usedPercent: 23,
          resetsAt: null,
          windowDurationMins: 300,
        },
        secondary: null,
        credits: null,
      },
      quotaByLimitId: {
        primary: {
          limitId: 'new-limit',
          limitName: null,
          planType: 'plus',
          primary: {
            usedPercent: 23,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: null,
          credits: null,
        },
      },
      lastUpdatedAt: Date.parse('2026-05-31T15:00:00.000Z'),
    });

    const [row] = readFallbackRows();
    const storedSnapshot = JSON.parse(row.snapshotJson ?? 'null');
    expect(storedSnapshot.session).toEqual(snapshot.session);
    expect(storedSnapshot.session.lastUpdatedAt).toBe(100);
    expect(storedSnapshot.quota.primary.usedPercent).toBe(23);
    expect(storedSnapshot.quotaByLimitId.primary.primary.usedPercent).toBe(23);
    expect(storedSnapshot.lastUpdatedAt).toBe(Date.parse('2026-05-31T15:00:00.000Z'));
    expect(row.lastRefreshedAt).toBe(123);
    expect(row.updatedAt).toBe(Date.parse('2026-05-31T15:00:00.000Z'));
    expect(result?.snapshot?.session).toEqual(snapshot.session);
    expect(result?.lastRefreshedAt).toBe(123);
  });

  it.each([
    {
      name: 'row yoksa',
      rows: [] as PersistedCodexAccountRow[],
    },
    {
      name: 'identity değişmişse',
      rows: [
        createRow('local-1', {
          accountId: 'acct_other',
          identityKey: 'acct_other',
          isActive: 1,
          snapshotJson: JSON.stringify(createSnapshot()),
        }),
      ],
    },
    {
      name: 'hesap aktif değilse',
      rows: [
        createRow('local-1', {
          accountId: 'acct_local',
          identityKey: 'acct_local',
          isActive: 0,
          snapshotJson: JSON.stringify(createSnapshot()),
        }),
      ],
    },
    {
      name: 'snapshot yoksa',
      rows: [
        createRow('local-1', {
          accountId: 'acct_local',
          identityKey: 'acct_local',
          isActive: 1,
          snapshotJson: null,
        }),
      ],
    },
  ])('quota-only merge fallback store içinde $name no-op döner', async ({ rows }) => {
    writeFallbackRows(rows);

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    const result = await CodexAccountStore.updateQuotaSnapshot({
      id: 'local-1',
      expectedIdentityKey: 'acct_local',
      quota: {
        limitId: 'new-limit',
        limitName: null,
        planType: 'plus',
        primary: {
          usedPercent: 23,
          resetsAt: null,
          windowDurationMins: 300,
        },
        secondary: null,
        credits: null,
      },
      quotaByLimitId: null,
      lastUpdatedAt: 456,
    });

    expect(result).toBeNull();
    expect(readFallbackRows()).toEqual(rows);
  });

  it('quota-only merge DB yolunda lastRefreshedAt yazmadan snapshot alanlarını merge eder', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-31T15:00:00.000Z'));
    const row = createRow('local-1', {
      accountId: 'acct_local',
      identityKey: 'acct_local',
      isActive: 1,
      snapshotJson: JSON.stringify(createSnapshot()),
      lastRefreshedAt: 123,
    });
    let updatePayload: Record<string, unknown> | null = null;
    const run = vi.fn();
    const orm = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            get: vi.fn(() => row),
          })),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((payload: Record<string, unknown>) => {
          updatePayload = payload;
          return {
            where: vi.fn(() => ({
              run,
            })),
          };
        }),
      })),
    };
    mockGetCodexDbConnection.mockReturnValue({ orm });

    const { CodexAccountStore } = await import('../../codex/codexAccountStore');

    const result = await CodexAccountStore.updateQuotaSnapshot({
      id: 'local-1',
      expectedIdentityKey: 'acct_local',
      quota: {
        limitId: 'new-limit',
        limitName: null,
        planType: 'plus',
        primary: {
          usedPercent: 23,
          resetsAt: null,
          windowDurationMins: 300,
        },
        secondary: null,
        credits: null,
      },
      quotaByLimitId: null,
      lastUpdatedAt: Date.parse('2026-05-31T15:00:00.000Z'),
    });

    expect(updatePayload).toEqual({
      snapshotJson: expect.any(String),
      lastQuotaDropAt: null,
      updatedAt: Date.parse('2026-05-31T15:00:00.000Z'),
    });
    expect(updatePayload).not.toHaveProperty('lastRefreshedAt');
    expect(run).toHaveBeenCalled();
    const payload = updatePayload as unknown as Record<string, unknown>;
    const storedSnapshot = JSON.parse(String(payload.snapshotJson));
    expect(storedSnapshot.session).toEqual(createSnapshot().session);
    expect(storedSnapshot.quota.primary.usedPercent).toBe(23);
    expect(result?.lastRefreshedAt).toBe(123);
  });
});
