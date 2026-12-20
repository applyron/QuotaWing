import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetAccount,
  mockGetActiveAccount,
  mockListAccounts,
  mockReadAuthFile,
  mockReadCodexAuthFile,
  mockGetCodexLoginPartition,
  mockProbeRuntimeStatusFromAuthFile,
  mockTryRecoverCodexAuthFromLoginPartition,
  mockUpdateSnapshot,
  mockUpsertAccount,
  mockWriteCodexAuthFile,
  runtime,
} = vi.hoisted(() => {
  const runtime = {
    id: 'global-local' as const,
    displayName: 'Global Codex CLI',
    installation: {
      platformSupported: true,
      available: true,
      reason: 'ready' as const,
      idePath: null,
      ideVersion: null,
      extensionPath: null,
      extensionVersion: null,
      codexCliPath: '/usr/bin/codex',
      extensionId: null,
    },
    authFilePath: '/home/test/.codex/auth.json',
    stateDbPath: null,
    storagePath: '/home/test/.codex',
    authLastUpdatedAt: null,
    extensionStateUpdatedAt: null,
    codexCliExecutionPath: '/usr/bin/codex',
  };

  return {
    mockGetAccount: vi.fn(),
    mockGetActiveAccount: vi.fn(),
    mockListAccounts: vi.fn(),
    mockReadAuthFile: vi.fn(),
    mockReadCodexAuthFile: vi.fn(),
    mockGetCodexLoginPartition: vi.fn(),
    mockProbeRuntimeStatusFromAuthFile: vi.fn(),
    mockTryRecoverCodexAuthFromLoginPartition: vi.fn(),
    mockUpdateSnapshot: vi.fn(),
    mockUpsertAccount: vi.fn(),
    mockWriteCodexAuthFile: vi.fn(),
    runtime,
  };
});

const inspectProcesses = vi.hoisted(() =>
  vi.fn(async () => ({ isBusy: false, inspectionFailed: false, blockers: [] })),
);
vi.mock('../../codex/codexAdapter/processState', () => ({
  getExternalGlobalCodexRuntimeState: inspectProcesses,
}));

vi.mock('../../codex/codexAccountStore', () => ({
  CodexAccountStore: {
    getAccount: mockGetAccount,
    getActiveAccount: mockGetActiveAccount,
    listAccounts: mockListAccounts,
    readAuthFile: mockReadAuthFile,
    updateSnapshot: mockUpdateSnapshot,
    upsertAccount: mockUpsertAccount,
  },
}));

vi.mock('../../codex/codexAuth', () => ({
  getCodexEmailHint: vi.fn(() => null),
  getCodexPlanTypeHint: vi.fn(() => 'plus'),
  getCodexWorkspaceFromAuthFile: vi.fn(() => null),
  readCodexAuthFile: mockReadCodexAuthFile,
  writeCodexAuthFile: mockWriteCodexAuthFile,
}));

vi.mock('../../codex/codexAdapter/status', () => ({
  createCodexClient: vi.fn(),
  createCurrentStatusFromRuntimes: vi.fn(
    (input: {
      runtimes: Array<{
        installation: unknown;
        session: unknown;
        liveAccountIdentityKey: string | null;
        quota: unknown;
        quotaByLimitId: unknown;
        lastUpdatedAt: number;
      }>;
      activeRuntimeId: 'global-local';
      fromCache: boolean;
    }) => {
      const selected = input.runtimes[0];
      return {
        installation: selected.installation,
        session: selected.session,
        liveAccountIdentityKey: selected.liveAccountIdentityKey,
        quota: selected.quota,
        quotaByLimitId: selected.quotaByLimitId,
        isProcessRunning: false,
        lastUpdatedAt: selected.lastUpdatedAt,
        fromCache: input.fromCache,
        activeRuntimeId: input.activeRuntimeId,
        requiresRuntimeSelection: false,
        hasRuntimeMismatch: false,
        pendingRuntimeApply: null,
        runtimes: input.runtimes,
      };
    },
  ),
  normalizeCodexAuthMode: vi.fn((value: string | null) => value),
  probeRuntimeStatusFromAuthFile: mockProbeRuntimeStatusFromAuthFile,
  waitForAuthFile: vi.fn(),
  withTemporaryCodexHome: vi.fn(),
}));

vi.mock('../../codex/codexPartitionRecovery', () => ({
  tryRecoverCodexAuthFromLoginPartition: mockTryRecoverCodexAuthFromLoginPartition,
}));

vi.mock('../../codex/codexLoginPartitionStore', () => ({
  getCodexLoginPartition: mockGetCodexLoginPartition,
  hasRecoverableCodexLoginPartition: vi.fn(
    (identityKey: string) => mockGetCodexLoginPartition(identityKey) !== null,
  ),
}));

import {
  refreshAccount,
  refreshAllAccounts,
  resetBackgroundCodexRefreshStateForTests,
} from '../../codex/codexAdapter/accountPool';
import type { CodexAccountRecord, CodexAuthFile, CodexRuntimeStatus } from '../../codex/types';

function createAuthFile(
  suffix: string,
  lastRefresh: string | null,
  accountId = 'acc-active',
): CodexAuthFile {
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      account_id: accountId,
      access_token: `access-${suffix}`,
      refresh_token: `refresh-${suffix}`,
      id_token: `id-${suffix}`,
    },
    last_refresh: lastRefresh,
  };
}

const storeAuthFile = createAuthFile('store', '2026-05-31T12:00:00.000Z');
const oldGlobalAuthFile = createAuthFile('global-old', '2026-05-31T11:00:00.000Z');
const freshGlobalAuthFile = createAuthFile('global-fresh', '2026-05-31T13:00:00.000Z');
const partitionRecoveredAuthFile = createAuthFile(
  'partition-recovered',
  '2026-05-31T13:10:00.000Z',
);

const activeAccount: CodexAccountRecord = {
  id: 'active-record',
  email: 'active@example.com',
  label: null,
  accountId: 'acc-active',
  authMode: 'chatgpt',
  workspace: null,
  isActive: true,
  sortOrder: 1,
  createdAt: 1,
  updatedAt: 2,
  lastRefreshedAt: Date.parse('2026-05-31T12:00:00.000Z'),
  snapshot: null,
};

const inactiveAccount: CodexAccountRecord = {
  ...activeAccount,
  id: 'inactive-record',
  email: 'inactive@example.com',
  isActive: false,
  lastRefreshedAt: Date.parse('2026-05-31T12:00:00.000Z'),
  snapshot: {
    session: {
      state: 'ready',
      accountType: 'chatgpt',
      authMode: 'chatgpt',
      email: 'inactive@example.com',
      planType: 'plus',
      requiresOpenaiAuth: false,
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt: Date.parse('2026-05-31T12:00:00.000Z'),
    },
    quota: null,
    quotaByLimitId: null,
    lastUpdatedAt: Date.parse('2026-05-31T12:00:00.000Z'),
  },
};

function createRuntimeStatus(
  authFile: CodexAuthFile,
  state: CodexRuntimeStatus['session']['state'] = 'ready',
): CodexRuntimeStatus {
  const lastUpdatedAt = Date.parse('2026-05-31T13:05:00.000Z');
  return {
    ...runtime,
    session: {
      state,
      accountType: state === 'ready' ? 'chatgpt' : null,
      authMode: authFile.auth_mode as 'chatgpt',
      email: state === 'ready' ? 'active@example.com' : null,
      planType: state === 'ready' ? 'plus' : null,
      requiresOpenaiAuth: state !== 'ready',
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt,
    },
    liveAccountIdentityKey: authFile.tokens?.account_id ?? null,
    quota: null,
    quotaByLimitId: null,
    lastUpdatedAt,
  };
}

describe('active Codex auth consistency', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-31T13:00:00.000Z'));
    vi.clearAllMocks();
    resetBackgroundCodexRefreshStateForTests();
    mockGetAccount.mockResolvedValue(activeAccount);
    mockGetActiveAccount.mockResolvedValue(activeAccount);
    mockListAccounts.mockResolvedValue([activeAccount]);
    mockReadAuthFile.mockResolvedValue(storeAuthFile);
    mockReadCodexAuthFile.mockReturnValue(storeAuthFile);
    mockGetCodexLoginPartition.mockReturnValue(null);
    mockUpdateSnapshot.mockResolvedValue(undefined);
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(null);
    mockUpsertAccount.mockImplementation(async (input: { authFile: CodexAuthFile }) => ({
      ...activeAccount,
      lastRefreshedAt: Date.parse('2026-05-31T13:05:00.000Z'),
      authMode: input.authFile.auth_mode,
      snapshot: null,
    }));
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(storeAuthFile),
      refreshedAuthFile: storeAuthFile,
      authError: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('refreshes the active account against global CODEX_HOME instead of a temp home', async () => {
    await refreshAccount({
      id: activeAccount.id,
      runtime,
      forceTokenRefresh: true,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
    });

    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: runtime.storagePath,
        refreshToken: false,
        writeAuthFile: false,
      }),
    );
  });

  it('does not overwrite global auth from the store during active refresh', async () => {
    mockReadCodexAuthFile.mockReturnValue(oldGlobalAuthFile);

    await refreshAccount({
      id: activeAccount.id,
      runtime,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
    });

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: runtime.storagePath,
        authFile: oldGlobalAuthFile,
        writeAuthFile: false,
        refreshToken: false,
      }),
    );
  });

  it('repairs same-identity global auth from the store only when explicit repair is allowed', async () => {
    mockReadCodexAuthFile.mockReturnValue(oldGlobalAuthFile);

    await refreshAccount({
      id: activeAccount.id,
      runtime,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
      allowGlobalAuthRepair: true,
    });

    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(storeAuthFile, runtime.authFilePath);
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: runtime.storagePath,
        authFile: storeAuthFile,
        writeAuthFile: false,
        refreshToken: false,
      }),
    );
  });

  it('checks for new writers immediately before an explicit repair', async () => {
    mockReadCodexAuthFile.mockReturnValue(oldGlobalAuthFile);
    inspectProcesses.mockResolvedValueOnce({ isBusy: true, inspectionFailed: true, blockers: [] });
    await refreshAccount({
      id: activeAccount.id,
      runtime,
      activeGlobalAuth: { codexHomePath: runtime.storagePath, authFilePath: runtime.authFilePath! },
      allowGlobalAuthRepair: true,
    });
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockProbeRuntimeStatusFromAuthFile).not.toHaveBeenCalled();
  });

  it('refreshes active global auth tokens only for explicit user-initiated active refresh', async () => {
    mockReadCodexAuthFile.mockReturnValue(storeAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(freshGlobalAuthFile),
      refreshedAuthFile: freshGlobalAuthFile,
      authError: null,
    });

    await refreshAccount({
      id: activeAccount.id,
      runtime,
      forceTokenRefresh: true,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
      allowActiveGlobalTokenRefresh: true,
    });

    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: runtime.storagePath,
        refreshToken: true,
        writeAuthFile: false,
      }),
    );
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: activeAccount.id,
        authFile: freshGlobalAuthFile,
      }),
    );
  });

  it('updates the store when global same-identity auth is newer', async () => {
    mockReadCodexAuthFile.mockReturnValue(freshGlobalAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(freshGlobalAuthFile),
      refreshedAuthFile: freshGlobalAuthFile,
      authError: null,
    });

    await refreshAccount({
      id: activeAccount.id,
      runtime,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
    });

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: activeAccount.id,
        authFile: freshGlobalAuthFile,
        makeActive: true,
      }),
    );
  });

  it('does not silently switch global auth when it belongs to another identity', async () => {
    mockReadCodexAuthFile.mockReturnValue(
      createAuthFile('global-other', '2026-05-31T13:00:00.000Z', 'acc-other'),
    );

    const result = await refreshAccount({
      id: activeAccount.id,
      runtime,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
    });

    expect(result).toBe(activeAccount);
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockProbeRuntimeStatusFromAuthFile).not.toHaveBeenCalled();
  });

  it('recovers token_revoked from a newer global auth before marking the account for re-login', async () => {
    mockReadCodexAuthFile.mockReturnValue(freshGlobalAuthFile);
    mockProbeRuntimeStatusFromAuthFile
      .mockResolvedValueOnce({
        status: createRuntimeStatus(storeAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_revoked',
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(freshGlobalAuthFile),
        refreshedAuthFile: freshGlobalAuthFile,
        authError: null,
      });

    await refreshAccount({
      id: activeAccount.id,
      runtime,
      forceTokenRefresh: true,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
    });

    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledTimes(2);
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        authFile: freshGlobalAuthFile,
      }),
    );
  });

  it('recovers token_revoked from the stored login partition when global and store recovery fail', async () => {
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(partitionRecoveredAuthFile);
    mockProbeRuntimeStatusFromAuthFile
      .mockResolvedValueOnce({
        status: createRuntimeStatus(storeAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_revoked',
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(storeAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_revoked',
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(partitionRecoveredAuthFile),
        refreshedAuthFile: partitionRecoveredAuthFile,
        authError: null,
      });

    await refreshAccount({
      id: activeAccount.id,
      runtime,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
    });

    expect(mockTryRecoverCodexAuthFromLoginPartition).toHaveBeenCalledWith({
      account: activeAccount,
      runtime,
    });
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        authFile: partitionRecoveredAuthFile,
      }),
    );
  });

  it('refreshes inactive accounts only on explicit manual refresh and stores the rotated auth', async () => {
    mockGetAccount.mockResolvedValue(inactiveAccount);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(storeAuthFile),
      refreshedAuthFile: freshGlobalAuthFile,
      authError: null,
    });

    await refreshAccount({
      id: inactiveAccount.id,
      runtime,
      forceTokenRefresh: true,
    });

    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: undefined,
        writeAuthFile: undefined,
        refreshToken: true,
      }),
    );
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: inactiveAccount.id,
        authFile: freshGlobalAuthFile,
      }),
    );
  });

  it('marks an inactive account as requiring re-login when explicit refresh detects token revocation', async () => {
    const reloginAccount = {
      ...inactiveAccount,
      snapshot: {
        ...inactiveAccount.snapshot!,
        session: {
          ...inactiveAccount.snapshot!.session,
          state: 'requires_login' as const,
          requiresOpenaiAuth: true,
        },
      },
    };
    mockGetAccount.mockResolvedValueOnce(inactiveAccount).mockResolvedValueOnce(reloginAccount);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(storeAuthFile, 'requires_login'),
      refreshedAuthFile: null,
      authError: 'token_revoked',
    });

    const result = await refreshAccount({
      id: inactiveAccount.id,
      runtime,
      forceTokenRefresh: true,
    });

    expect(result).toBe(reloginAccount);
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      inactiveAccount.id,
      expect.objectContaining({
        session: expect.objectContaining({
          state: 'requires_login',
          requiresOpenaiAuth: true,
        }),
        quota: inactiveAccount.snapshot?.quota,
      }),
      expect.objectContaining({ reason: expect.any(String) }),
    );
    expect(mockUpsertAccount).not.toHaveBeenCalled();
  });

  it('recovers an inactive account from its stored login partition before requiring re-login', async () => {
    mockGetAccount.mockResolvedValue(inactiveAccount);
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(partitionRecoveredAuthFile);
    mockProbeRuntimeStatusFromAuthFile
      .mockResolvedValueOnce({
        status: createRuntimeStatus(storeAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_revoked',
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(storeAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_revoked',
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(partitionRecoveredAuthFile),
        refreshedAuthFile: null,
        authError: null,
      });

    await refreshAccount({
      id: inactiveAccount.id,
      runtime,
      forceTokenRefresh: true,
    });

    expect(mockTryRecoverCodexAuthFromLoginPartition).toHaveBeenCalledWith({
      account: inactiveAccount,
      runtime,
    });
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: inactiveAccount.id,
        authFile: partitionRecoveredAuthFile,
      }),
    );
  });

  it('refreshes inactive quota using isolated auth without rotating a token or activating the account', async () => {
    mockListAccounts.mockResolvedValue([inactiveAccount]);
    const quota = {
      limitId: 'codex',
      limitName: null,
      planType: 'plus',
      primary: { usedPercent: 33, windowDurationMins: 300, resetsAt: null },
      secondary: null,
      credits: null,
      availableResets: 3,
    };
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: { ...createRuntimeStatus(storeAuthFile), quota },
      authError: null,
      refreshedAuthFile: freshGlobalAuthFile,
    });
    await refreshAllAccounts(runtime, { background: true, refreshStaleTokens: true });
    const [input] = mockProbeRuntimeStatusFromAuthFile.mock.calls[0];
    expect(input.refreshToken).toBe(false);
    expect(input.codexHomePath).toBeUndefined();
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      inactiveAccount.id,
      expect.objectContaining({ quota }),
      { reason: 'background_quota_refresh' },
    );
    expect(mockUpsertAccount).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockReadCodexAuthFile).not.toHaveBeenCalled();
  });

  it('keeps prior data stale on identity conflict and continues the scheduled batch', async () => {
    const quota = {
      limitId: 'codex',
      limitName: null,
      planType: 'plus',
      primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: null },
      secondary: null,
      credits: null,
      availableResets: 1,
    };
    const first = { ...inactiveAccount, snapshot: { ...inactiveAccount.snapshot!, quota } };
    const second = { ...inactiveAccount, id: 'other', accountId: 'acc-other' };
    const otherAuth = createAuthFile('other', storeAuthFile.last_refresh, 'acc-other');
    mockListAccounts.mockResolvedValue([first, second]);
    mockReadAuthFile.mockResolvedValueOnce(storeAuthFile).mockResolvedValueOnce(otherAuth);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: { ...createRuntimeStatus(otherAuth), quota: { ...quota, availableResets: 4 } },
      authError: null,
      refreshedAuthFile: null,
    });
    await refreshAllAccounts(runtime, { background: true, refreshStaleTokens: true });
    expect(mockUpdateSnapshot).toHaveBeenNthCalledWith(
      1,
      first.id,
      { ...first.snapshot, quota: { ...quota, stale: true } },
      { reason: 'quota_refresh_failed' },
    );
    expect(mockUpdateSnapshot).toHaveBeenNthCalledWith(
      2,
      second.id,
      expect.objectContaining({ quota: expect.objectContaining({ availableResets: 4 }) }),
      { reason: 'background_quota_refresh' },
    );
    expect(mockUpsertAccount).not.toHaveBeenCalled();
  });

  it('refreshes stale inactive accounts in the background without touching global auth', async () => {
    const staleInactiveAuthFile = createAuthFile('inactive-stale', '2026-05-30T23:00:00.000Z');
    mockListAccounts.mockResolvedValue([inactiveAccount]);
    mockGetAccount.mockResolvedValue(inactiveAccount);
    mockReadAuthFile.mockResolvedValue(staleInactiveAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(staleInactiveAuthFile),
      refreshedAuthFile: freshGlobalAuthFile,
      authError: null,
    });

    await refreshAllAccounts(runtime, {
      background: true,
      refreshStaleTokens: true,
    });

    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: undefined,
        writeAuthFile: undefined,
        refreshToken: true,
      }),
    );
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: inactiveAccount.id,
        authFile: freshGlobalAuthFile,
      }),
    );
  });

  it('refreshes stale active global auth in the background when global auth matches', async () => {
    const staleActiveAuthFile = createAuthFile('active-stale', '2026-05-30T23:00:00.000Z');
    mockListAccounts.mockResolvedValue([activeAccount]);
    mockGetAccount.mockResolvedValue(activeAccount);
    mockReadAuthFile.mockResolvedValue(staleActiveAuthFile);
    mockReadCodexAuthFile.mockReturnValue(staleActiveAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(staleActiveAuthFile),
      refreshedAuthFile: freshGlobalAuthFile,
      authError: null,
    });

    await refreshAllAccounts(runtime, {
      background: true,
      refreshStaleTokens: true,
      activeGlobalAuth: {
        codexHomePath: runtime.storagePath,
        authFilePath: runtime.authFilePath!,
      },
      allowActiveGlobalTokenRefresh: true,
    });

    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: runtime.storagePath,
        writeAuthFile: false,
        refreshToken: true,
      }),
    );
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: activeAccount.id,
        authFile: freshGlobalAuthFile,
      }),
    );
  });

  it('refreshes stale active accounts through temp auth when background scheduler has no global context', async () => {
    const staleActiveAuthFile = createAuthFile('active-busy-stale', '2026-05-30T23:00:00.000Z');
    mockListAccounts.mockResolvedValue([activeAccount]);
    mockGetAccount.mockResolvedValue(activeAccount);
    mockReadAuthFile.mockResolvedValue(staleActiveAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(staleActiveAuthFile),
      refreshedAuthFile: freshGlobalAuthFile,
      authError: null,
    });

    await refreshAllAccounts(runtime, {
      background: true,
      refreshStaleTokens: true,
      includeActive: true,
    });

    expect(mockReadCodexAuthFile).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: undefined,
        writeAuthFile: undefined,
        refreshToken: true,
      }),
    );
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: activeAccount.id,
        authFile: freshGlobalAuthFile,
      }),
    );
  });

  it('recovers active background accounts from a login partition without global auth access', async () => {
    mockListAccounts.mockResolvedValue([activeAccount]);
    mockGetAccount.mockResolvedValue(activeAccount);
    mockReadAuthFile.mockResolvedValue(null);
    mockGetCodexLoginPartition.mockReturnValue('persist:quotawing-active');
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(partitionRecoveredAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(partitionRecoveredAuthFile),
      refreshedAuthFile: null,
      authError: null,
    });

    await refreshAllAccounts(runtime, {
      background: true,
      refreshStaleTokens: true,
      includeActive: true,
    });

    expect(mockReadCodexAuthFile).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockTryRecoverCodexAuthFromLoginPartition).toHaveBeenCalledWith({
      account: activeAccount,
      runtime,
    });
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: activeAccount.id,
        authFile: partitionRecoveredAuthFile,
      }),
    );
  });

  it('marks background token revocation as requiring re-login after recovery fails', async () => {
    const staleInactiveAuthFile = createAuthFile('inactive-revoked', '2026-05-30T23:00:00.000Z');
    mockListAccounts.mockResolvedValue([inactiveAccount]);
    mockGetAccount.mockResolvedValue(inactiveAccount);
    mockReadAuthFile.mockResolvedValue(staleInactiveAuthFile);
    mockProbeRuntimeStatusFromAuthFile
      .mockResolvedValueOnce({
        status: createRuntimeStatus(staleInactiveAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_revoked',
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(staleInactiveAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_revoked',
      });

    await refreshAllAccounts(runtime, {
      background: true,
      refreshStaleTokens: true,
    });

    expect(mockTryRecoverCodexAuthFromLoginPartition).toHaveBeenCalledWith({
      account: inactiveAccount,
      runtime,
    });
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      inactiveAccount.id,
      expect.objectContaining({
        session: expect.objectContaining({
          state: 'requires_login',
          requiresOpenaiAuth: true,
        }),
      }),
      expect.objectContaining({ reason: expect.any(String) }),
    );
  });

  it('recovers background accounts from a login partition when stored auth is missing', async () => {
    const reloginAccount = {
      ...inactiveAccount,
      snapshot: {
        ...inactiveAccount.snapshot!,
        session: {
          ...inactiveAccount.snapshot!.session,
          state: 'requires_login' as const,
          requiresOpenaiAuth: true,
        },
      },
    };
    mockListAccounts.mockResolvedValue([reloginAccount]);
    mockGetAccount.mockResolvedValue(reloginAccount);
    mockReadAuthFile.mockResolvedValue(null);
    mockGetCodexLoginPartition.mockReturnValue('persist:quotawing-inactive');
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(partitionRecoveredAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(partitionRecoveredAuthFile),
      refreshedAuthFile: null,
      authError: null,
    });

    await refreshAllAccounts(runtime, {
      background: true,
      refreshStaleTokens: true,
    });

    expect(mockTryRecoverCodexAuthFromLoginPartition).toHaveBeenCalledWith({
      account: reloginAccount,
      runtime,
    });
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: reloginAccount.id,
        authFile: partitionRecoveredAuthFile,
      }),
    );
  });
});
