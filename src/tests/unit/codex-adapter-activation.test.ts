import { createHash } from 'crypto';
import fs from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockEnsureCurrentDefaultSessionStored,
  mockClearCodexLoginBrowserPartition,
  mockGetAccount,
  mockGetActiveRuntimeOrThrow,
  mockGetRuntimeById,
  mockGetActiveAccount,
  mockProbeRuntimeStatusFromAuthFile,
  mockReadPendingCodexActivation,
  mockReadAuthFile,
  mockReadCachedStatus,
  mockReadCodexAuthFile,
  mockRemoveCodexAuthFile,
  mockRemoveAccount,
  mockRunWithCodexSwitchLock,
  mockSetActive,
  mockSetActiveIfCurrentMatches,
  mockRemoveCodexLoginPartition,
  mockGetExternalGlobalCodexRuntimeState,
  mockRefreshAllAccounts,
  mockSyncActiveCodexAccountQuotaOnly,
  mockSyncCurrentSessionIntoPool,
  mockToStoredSnapshot,
  mockUpsertAccount,
  mockWritePendingCodexActivation,
  mockWriteCachedStatus,
  mockWriteCodexAuthFile,
  mockCommitCodexGlobalAuthFile,
  mockRollbackCodexGlobalAuthCommit,
  runtime,
} = vi.hoisted(() => {
  const installation = {
    platformSupported: true,
    available: true,
    reason: 'ready' as const,
    idePath: '/usr/bin/codex',
    ideVersion: null,
    extensionPath: null,
    extensionVersion: null,
    codexCliPath: '/usr/bin/codex',
    extensionId: null,
  };
  const runtime = {
    id: 'global-local' as const,
    displayName: 'Global Codex CLI',
    installation,
    authFilePath: '/home/test/.codex/auth.json',
    stateDbPath: null,
    storagePath: '/home/test/.codex',
    authLastUpdatedAt: null,
    extensionStateUpdatedAt: null,
    codexCliExecutionPath: '/usr/bin/codex',
  };

  return {
    mockEnsureCurrentDefaultSessionStored: vi.fn(),
    mockClearCodexLoginBrowserPartition: vi.fn(),
    mockGetAccount: vi.fn(),
    mockGetActiveRuntimeOrThrow: vi.fn(),
    mockGetRuntimeById: vi.fn(),
    mockGetActiveAccount: vi.fn(),
    mockProbeRuntimeStatusFromAuthFile: vi.fn(),
    mockReadPendingCodexActivation: vi.fn(),
    mockReadAuthFile: vi.fn(),
    mockReadCachedStatus: vi.fn(),
    mockReadCodexAuthFile: vi.fn(),
    mockRemoveCodexAuthFile: vi.fn(),
    mockRemoveAccount: vi.fn(),
    mockRunWithCodexSwitchLock: vi.fn(),
    mockSetActive: vi.fn(),
    mockSetActiveIfCurrentMatches: vi.fn(),
    mockRemoveCodexLoginPartition: vi.fn(),
    mockGetExternalGlobalCodexRuntimeState: vi.fn(),
    mockRefreshAllAccounts: vi.fn(),
    mockSyncActiveCodexAccountQuotaOnly: vi.fn(),
    mockSyncCurrentSessionIntoPool: vi.fn(),
    mockToStoredSnapshot: vi.fn(),
    mockUpsertAccount: vi.fn(),
    mockWritePendingCodexActivation: vi.fn(),
    mockWriteCachedStatus: vi.fn(),
    mockWriteCodexAuthFile: vi.fn(),
    mockCommitCodexGlobalAuthFile: vi.fn(),
    mockRollbackCodexGlobalAuthCommit: vi.fn(),
    runtime,
  };
});

vi.mock('../../codex/codexAccountStore', () => ({
  CodexAccountStore: {
    getActiveAccount: mockGetActiveAccount,
    getAccount: mockGetAccount,
    readAuthFile: mockReadAuthFile,
    removeAccount: mockRemoveAccount,
    setActive: mockSetActive,
    setActiveIfCurrentMatches: mockSetActiveIfCurrentMatches,
    upsertAccount: mockUpsertAccount,
  },
}));

vi.mock('../../codex/codexAuth', () => ({
  removeCodexAuthFile: mockRemoveCodexAuthFile,
  readCodexAuthFile: mockReadCodexAuthFile,
  writeCodexAuthFile: mockWriteCodexAuthFile,
}));

vi.mock('../../codex/codexGlobalAuthCommit', () => ({
  commitCodexGlobalAuthFile: mockCommitCodexGlobalAuthFile,
  rollbackCodexGlobalAuthCommit: mockRollbackCodexGlobalAuthCommit,
}));

vi.mock('../../codex/codexLoginBrowserWindowService', () => ({
  clearCodexLoginBrowserPartition: mockClearCodexLoginBrowserPartition,
}));

vi.mock('../../codex/codexLoginPartitionStore', () => ({
  removeCodexLoginPartition: mockRemoveCodexLoginPartition,
}));

vi.mock('../../codex/codexSwitchLock', () => ({
  runWithCodexSwitchLock: mockRunWithCodexSwitchLock,
}));

vi.mock('../../codex/codexAdapter/runtimeEnvironment', () => ({
  createRuntimeSelection: () => ({
    runtimes: [runtime],
    activeRuntimeId: runtime.id,
    requiresRuntimeSelection: false,
  }),
  getActiveRuntimeOrThrow: mockGetActiveRuntimeOrThrow,
  getRuntimeById: mockGetRuntimeById,
}));

vi.mock('../../codex/codexAdapter/status', () => ({
  buildUnavailableSession: vi.fn((state: string) => ({
    state,
    accountType: null,
    authMode: null,
    email: null,
    planType: null,
    requiresOpenaiAuth: state !== 'ready',
    serviceTier: null,
    agentMode: null,
    lastUpdatedAt: Date.now(),
  })),
  createCurrentStatusFromRuntimes: vi.fn(
    (input: {
      runtimes: Array<{
        session: unknown;
        quota: unknown;
        quotaByLimitId: unknown;
        installation: unknown;
        liveAccountIdentityKey: string | null;
        lastUpdatedAt: number;
      }>;
      activeRuntimeId: 'global-local';
      fromCache: boolean;
    }) => {
      const selectedRuntime = input.runtimes[0];
      return {
        installation: selectedRuntime.installation,
        session: selectedRuntime.session,
        liveAccountIdentityKey: selectedRuntime.liveAccountIdentityKey,
        quota: selectedRuntime.quota,
        quotaByLimitId: selectedRuntime.quotaByLimitId,
        isProcessRunning: true,
        lastUpdatedAt: selectedRuntime.lastUpdatedAt,
        fromCache: input.fromCache,
        activeRuntimeId: input.activeRuntimeId,
        requiresRuntimeSelection: false,
        hasRuntimeMismatch: false,
        pendingRuntimeApply: null,
        runtimes: input.runtimes,
      };
    },
  ),
  createRuntimeStatusSnapshot: vi.fn((runtime: unknown, status: unknown) => ({
    ...(runtime as Record<string, unknown>),
    ...(status as Record<string, unknown>),
  })),
  createUnavailableRuntimeStatus: vi.fn(),
  getMergedInstallationStatus: vi.fn(),
  getRuntimeMismatch: vi.fn(() => false),
  probeRuntimeStatusFromAuthFile: mockProbeRuntimeStatusFromAuthFile,
  readCachedStatus: mockReadCachedStatus,
  writeCachedStatus: mockWriteCachedStatus,
}));

vi.mock('../../codex/codexAdapter/accountIdentity', () => ({
  getPreferredCodexEmail: vi.fn((_authFile: unknown, fallback?: string | null) => fallback ?? null),
  getPreferredPersistedWorkspace: vi.fn(
    (input: { derivedWorkspace?: unknown; existingWorkspace?: unknown }) =>
      input.derivedWorkspace ?? input.existingWorkspace ?? null,
  ),
  getResolvedCodexWorkspace: vi.fn(() => null),
}));

vi.mock('../../codex/codexAdapter/pendingActivation', () => ({
  readPendingCodexActivation: mockReadPendingCodexActivation,
  writePendingCodexActivation: mockWritePendingCodexActivation,
}));

vi.mock('../../codex/codexAdapter/processState', () => ({
  getCodexProcessFingerprintKey: (processInfo: {
    pid: number;
    ppid: number | null;
    startedAt: number | null;
    kind: string;
  }) =>
    [
      processInfo.kind,
      processInfo.pid,
      processInfo.ppid ?? 'unknown-parent',
      processInfo.startedAt ?? 'unknown-start',
    ].join(':'),
  getExternalGlobalCodexRuntimeState: mockGetExternalGlobalCodexRuntimeState,
  isCodexRuntimeStateOwnedByUserEditors: () => true,
}));

vi.mock('../../codex/codexAdapter/activeQuotaSync', () => ({
  syncActiveCodexAccountQuotaOnly: mockSyncActiveCodexAccountQuotaOnly,
}));

vi.mock('../../codex/codexAdapter/accountPool', () => ({
  addAccount: vi.fn(),
  createNonDestructiveStoredSnapshot: vi.fn((_account: unknown, status: never) =>
    mockToStoredSnapshot(status),
  ),
  ensureCurrentDefaultSessionStored: mockEnsureCurrentDefaultSessionStored,
  listAccounts: vi.fn(),
  refreshAccount: vi.fn(),
  refreshAllAccounts: mockRefreshAllAccounts,
  syncCurrentSessionIntoPool: mockSyncCurrentSessionIntoPool,
  toCodexAccountStoreError: vi.fn((error: unknown) => error),
  toStoredSnapshot: mockToStoredSnapshot,
}));

import { CodexAdapter } from '../../codex/codexAdapter';
import type { CodexAccountRecord, CodexAuthFile, CodexRuntimeStatus } from '../../codex/types';

const targetAuthFile: CodexAuthFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  tokens: {
    account_id: 'acc-target',
    access_token: 'target-access',
    refresh_token: 'target-refresh',
    id_token: 'target-id',
  },
  last_refresh: null,
};

const refreshedTargetAuthFile: CodexAuthFile = {
  ...targetAuthFile,
  tokens: {
    ...targetAuthFile.tokens!,
    access_token: 'target-access-refreshed',
    refresh_token: 'target-refresh-refreshed',
  },
  last_refresh: '2026-05-31T00:00:00.000Z',
};

const olderTargetAuthFile: CodexAuthFile = {
  ...targetAuthFile,
  tokens: {
    ...targetAuthFile.tokens!,
    access_token: 'target-access-old',
    refresh_token: 'target-refresh-old',
  },
  last_refresh: '2026-05-31T10:00:00.000Z',
};

const fresherGlobalTargetAuthFile: CodexAuthFile = {
  ...targetAuthFile,
  tokens: {
    ...targetAuthFile.tokens!,
    access_token: 'target-access-global-fresh',
    refresh_token: 'target-refresh-global-fresh',
  },
  last_refresh: '2026-05-31T12:00:00.000Z',
};

const currentAuthFile: CodexAuthFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  tokens: {
    account_id: 'acc-current',
    access_token: 'current-access',
    refresh_token: 'current-refresh',
    id_token: 'current-id',
  },
  last_refresh: null,
};

const targetAccount: CodexAccountRecord = {
  id: 'target-account',
  email: 'target@example.com',
  label: null,
  accountId: 'acc-target',
  authMode: 'chatgpt',
  workspace: null,
  isActive: false,
  sortOrder: 1,
  createdAt: 1,
  updatedAt: 2,
  lastRefreshedAt: 2,
  snapshot: null,
};

function createRuntimeStatus(
  authFile: CodexAuthFile,
  state: CodexRuntimeStatus['session']['state'] = 'ready',
): CodexRuntimeStatus {
  const lastUpdatedAt = Date.now();
  return {
    ...runtime,
    session: {
      state,
      accountType: state === 'ready' ? 'chatgpt' : null,
      authMode: authFile.auth_mode as 'chatgpt',
      email: state === 'ready' ? 'target@example.com' : null,
      planType: state === 'ready' ? 'plus' : null,
      requiresOpenaiAuth: state !== 'ready',
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt,
    },
    liveAccountIdentityKey: authFile.tokens?.account_id ?? null,
    quota:
      state === 'ready'
        ? {
            limitId: null,
            limitName: null,
            planType: 'plus',
            primary: {
              usedPercent: 20,
              resetsAt: null,
              windowDurationMins: 300,
            },
            secondary: {
              usedPercent: 40,
              resetsAt: null,
              windowDurationMins: 10080,
            },
            credits: null,
          }
        : null,
    quotaByLimitId: null,
    lastUpdatedAt,
  };
}

function getTestCodexAuthFingerprint(authFile: CodexAuthFile | null): string | null {
  if (!authFile) {
    return null;
  }

  return createHash('sha256')
    .update(
      JSON.stringify({
        authMode: authFile.auth_mode ?? null,
        apiKey: authFile.OPENAI_API_KEY ?? null,
        tokens: authFile.tokens
          ? {
              accountId: authFile.tokens.account_id,
              accessToken: authFile.tokens.access_token,
              refreshToken: authFile.tokens.refresh_token,
              idToken: authFile.tokens.id_token,
            }
          : null,
        lastRefresh: authFile.last_refresh ?? null,
      }),
    )
    .digest('hex');
}

describe('CodexAdapter activation auth safety', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRunWithCodexSwitchLock.mockImplementation((action: () => unknown) => action());
    mockGetActiveRuntimeOrThrow.mockReturnValue(runtime);
    mockGetRuntimeById.mockReturnValue(runtime);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(targetAuthFile),
      refreshedAuthFile: null,
    });
    mockGetAccount.mockResolvedValue(targetAccount);
    mockGetActiveAccount.mockResolvedValue(targetAccount);
    mockReadAuthFile.mockResolvedValue(targetAuthFile);
    mockReadCodexAuthFile.mockReturnValue(targetAuthFile);
    mockReadPendingCodexActivation.mockResolvedValue(null);
    mockWritePendingCodexActivation.mockResolvedValue(undefined);
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: false,
      blockers: [],
      inspectionFailed: false,
    });
    mockSetActive.mockResolvedValue(undefined);
    mockSetActiveIfCurrentMatches.mockImplementation(async (id: string) => mockSetActive(id));
    mockCommitCodexGlobalAuthFile.mockImplementation(
      (input: {
        authFilePath: string;
        targetAuthFile: CodexAuthFile;
        validateStagedAuthFile?: (authFile: CodexAuthFile) => void;
      }) => {
        const previousAuthFile = mockReadCodexAuthFile(input.authFilePath);
        input.validateStagedAuthFile?.(input.targetAuthFile);
        mockWriteCodexAuthFile(input.targetAuthFile, input.authFilePath);
        const committedAuthFile = mockReadCodexAuthFile(input.authFilePath);
        if (
          !committedAuthFile ||
          getTestCodexAuthFingerprint(committedAuthFile) !==
            getTestCodexAuthFingerprint(input.targetAuthFile)
        ) {
          throw new Error('CODEX_GLOBAL_AUTH_WRITE_VERIFY_FAILED');
        }

        return {
          authFilePath: input.authFilePath,
          previousAuthFile,
          committedAuthFile,
          committedAuthMtimeMs: null,
          previousAuthHash: getTestCodexAuthFingerprint(previousAuthFile),
          targetAuthHash: getTestCodexAuthFingerprint(input.targetAuthFile),
          rollbackAvailable: true,
          paths: {
            nextPath: `${input.authFilePath}.quotawing-next`,
          },
        };
      },
    );
    mockRollbackCodexGlobalAuthCommit.mockImplementation(
      (commit: {
        authFilePath: string;
        previousAuthFile: CodexAuthFile | null;
        committedAuthFile: CodexAuthFile;
      }) => {
        const currentAuthFile = mockReadCodexAuthFile(commit.authFilePath);
        if (
          getTestCodexAuthFingerprint(currentAuthFile) !==
          getTestCodexAuthFingerprint(commit.committedAuthFile)
        ) {
          return { status: 'skipped_external_change' };
        }

        if (commit.previousAuthFile) {
          mockWriteCodexAuthFile(commit.previousAuthFile, commit.authFilePath);
          return { status: 'restored_previous' };
        }

        mockRemoveCodexAuthFile(commit.authFilePath);
        return { status: 'removed_target' };
      },
    );
    mockUpsertAccount.mockImplementation(async (input: { authFile: CodexAuthFile }) => ({
      ...targetAccount,
      snapshot: mockToStoredSnapshot.mock.results.at(-1)?.value ?? null,
      lastRefreshedAt: Date.now(),
      updatedAt: Date.now(),
      authMode: input.authFile.auth_mode,
    }));
    mockToStoredSnapshot.mockImplementation((status) => ({
      session: status.session,
      quota: status.quota,
      quotaByLimitId: status.quotaByLimitId,
      lastUpdatedAt: status.lastUpdatedAt,
    }));
    mockReadCachedStatus.mockReturnValue(null);
    mockEnsureCurrentDefaultSessionStored.mockResolvedValue(undefined);
    mockSyncActiveCodexAccountQuotaOnly.mockResolvedValue({
      account: targetAccount,
      didAttempt: false,
      didUpdate: false,
    });
    mockSyncCurrentSessionIntoPool.mockResolvedValue(undefined);
    mockRefreshAllAccounts.mockResolvedValue([targetAccount]);
    mockRemoveAccount.mockResolvedValue(undefined);
    mockRemoveCodexAuthFile.mockReturnValue(undefined);
    mockRemoveCodexLoginPartition.mockReturnValue(null);
    mockClearCodexLoginBrowserPartition.mockResolvedValue(undefined);
  });

  it('rejects ready sessions with no live identity without persisting that snapshot', async () => {
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: { ...createRuntimeStatus(targetAuthFile), liveAccountIdentityKey: null },
      refreshedAuthFile: null,
    });
    await expect(new CodexAdapter().verifyActiveAccountReady(targetAccount.id)).rejects.toThrow(
      'IDENTITY_MISMATCH',
    );
    expect(mockUpsertAccount).not.toHaveBeenCalled();
  });

  it('rejects an auth file replaced during the live probe', async () => {
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(async () => {
      mockReadCodexAuthFile.mockReturnValue(currentAuthFile);
      return { status: createRuntimeStatus(targetAuthFile), refreshedAuthFile: null };
    });
    await expect(new CodexAdapter().verifyActiveAccountReady(targetAccount.id)).rejects.toThrow(
      'IDENTITY_MISMATCH',
    );
    expect(mockUpsertAccount).not.toHaveBeenCalled();
  });

  it('probes refreshed status without refreshing Codex tokens', async () => {
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(targetAuthFile),
      refreshedAuthFile: refreshedTargetAuthFile,
      authError: null,
    });

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        codexHomePath: runtime.storagePath,
        writeAuthFile: false,
        refreshToken: false,
      }),
    );
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockSyncCurrentSessionIntoPool).toHaveBeenCalledWith(expect.any(Object), targetAuthFile);
  });

  it('does not sync or quarantine a superseded probe when global auth changes', async () => {
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(async () => {
      mockReadCodexAuthFile.mockReturnValue(currentAuthFile);
      return { status: createRuntimeStatus(targetAuthFile), refreshedAuthFile: null };
    });
    const status = await new CodexAdapter().getCurrentStatus({ refresh: true });
    expect(status.liveAccountIdentityKey).toBeNull();
    expect(status.session.state).toBe('unavailable');
    expect(mockSyncCurrentSessionIntoPool).not.toHaveBeenCalled();
    expect(mockEnsureCurrentDefaultSessionStored).not.toHaveBeenCalled();
  });

  it('protects the previous account during recovery against deletion and refresh writes', async () => {
    mockReadPendingCodexActivation.mockResolvedValue({
      recordId: 'next',
      expectedActiveAccountId: targetAccount.id,
      transactionId: 'pending',
    });
    const adapter = new CodexAdapter();
    await expect(adapter.deleteAccount(targetAccount.id)).rejects.toThrow(
      'CODEX_PENDING_ACTIVATION_UNRESOLVED',
    );
    await expect(adapter.refreshAllAccounts()).rejects.toThrow(
      'CODEX_PENDING_ACTIVATION_UNRESOLVED',
    );
    expect(mockRemoveAccount).not.toHaveBeenCalled();
    expect(mockRefreshAllAccounts).not.toHaveBeenCalled();
  });

  it('persists terminal Codex auth probe failures as requiring login instead of a fresh ready snapshot', async () => {
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(targetAuthFile, 'requires_login'),
      refreshedAuthFile: null,
      authError: 'token_revoked',
    });

    const status = await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(status.session.state).toBe('requires_login');
    expect(mockSyncCurrentSessionIntoPool).not.toHaveBeenCalled();
    expect(mockEnsureCurrentDefaultSessionStored).toHaveBeenCalledWith(targetAuthFile, {
      preferredStatus: expect.objectContaining({
        session: expect.objectContaining({
          state: 'requires_login',
        }),
      }),
      makeActive: true,
    });
  });

  it('does not overwrite global auth when the stored server auth cannot be validated', async () => {
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(targetAuthFile, 'requires_login'),
      refreshedAuthFile: null,
      authError: null,
    });

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'CODEX_STORED_AUTH_REQUIRES_LOGIN',
    );

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockEnsureCurrentDefaultSessionStored).not.toHaveBeenCalled();
  });

  it('does not probe or queue activation for accounts already marked as requiring login', async () => {
    mockGetAccount.mockResolvedValue({
      ...targetAccount,
      snapshot: {
        session: {
          state: 'requires_login',
          accountType: 'chatgpt',
          authMode: 'chatgpt',
          email: 'target@example.com',
          planType: 'plus',
          requiresOpenaiAuth: true,
          serviceTier: null,
          agentMode: null,
          lastUpdatedAt: 1,
        },
        quota: null,
        quotaByLimitId: null,
        lastUpdatedAt: 1,
      },
    });

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'CODEX_STORED_AUTH_REQUIRES_LOGIN',
    );

    expect(mockReadAuthFile).not.toHaveBeenCalled();
    expect(mockProbeRuntimeStatusFromAuthFile).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it('queues activation without touching global auth while Codex is running', async () => {
    const blocker = {
      pid: 100,
      ppid: 10,
      startedAt: 1000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [blocker],
      inspectionFailed: false,
    });

    const activation = await new CodexAdapter().activateAccount(targetAccount.id);

    expect(activation.deferredUntilIdeRestart).toBe(true);
    expect(activation.account).toBe(targetAccount);
    expect(mockWritePendingCodexActivation).toHaveBeenCalledWith({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: expect.any(Number),
      expectedActiveAccountId: targetAccount.id,
      blockedProcesses: [blocker],
      appliedAt: null,
    });
    expect(mockProbeRuntimeStatusFromAuthFile).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it('includes the active account for background temp-probe refresh while Codex is running', async () => {
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [
        {
          pid: 100,
          ppid: 10,
          startedAt: 1000,
          command: 'codex app-server',
          codexHome: null,
          kind: 'vscode-extension' as const,
        },
      ],
      inspectionFailed: false,
    });

    await new CodexAdapter().refreshAllAccounts({
      background: true,
      refreshStaleTokens: true,
      allowActiveBusyTempProbe: true,
    });

    expect(mockReadCodexAuthFile).not.toHaveBeenCalled();
    expect(mockRefreshAllAccounts).toHaveBeenCalledWith(
      runtime,
      expect.objectContaining({
        background: true,
        forceTokenRefresh: false,
        refreshStaleTokens: true,
        includeActive: true,
        activeGlobalAuth: undefined,
        allowActiveGlobalTokenRefresh: true,
        allowGlobalAuthRepair: false,
      }),
    );
  });

  it('keeps user-initiated pool refresh from probing the active account while Codex is running', async () => {
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [
        {
          pid: 100,
          ppid: 10,
          startedAt: 1000,
          command: 'codex app-server',
          codexHome: null,
          kind: 'vscode-extension' as const,
        },
      ],
      inspectionFailed: false,
    });

    await new CodexAdapter().refreshAllAccounts();

    expect(mockReadCodexAuthFile).not.toHaveBeenCalled();
    expect(mockRefreshAllAccounts).toHaveBeenCalledWith(
      runtime,
      expect.objectContaining({
        forceTokenRefresh: true,
        refreshStaleTokens: false,
        includeActive: false,
        activeGlobalAuth: undefined,
        allowActiveGlobalTokenRefresh: true,
        allowGlobalAuthRepair: true,
      }),
    );
  });

  it('writes the stored auth file during activation without refreshing tokens', async () => {
    let globalAuthFile = currentAuthFile;
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile:
          authFile.tokens?.account_id === targetAuthFile.tokens?.account_id
            ? refreshedTargetAuthFile
            : null,
      }),
    );

    await new CodexAdapter().activateAccount(targetAccount.id);

    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: targetAccount.id,
        authFile: targetAuthFile,
        makeActive: false,
      }),
    );
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        refreshToken: false,
      }),
    );
    expect(mockEnsureCurrentDefaultSessionStored).toHaveBeenCalledWith(
      currentAuthFile,
      expect.objectContaining({
        makeActive: true,
      }),
    );
    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(targetAuthFile, runtime.authFilePath);
    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
    expect(mockSetActiveIfCurrentMatches).toHaveBeenCalledWith(
      targetAccount.id,
      targetAccount.id,
      expect.objectContaining({
        operationId: expect.any(String),
        rollbackAvailable: true,
        reason: 'direct_activation',
      }),
    );
  });

  it('yerel transaction aktivasyonunda son canlı probeu koordinatöre bırakır', async () => {
    const previousActiveAccount = {
      ...targetAccount,
      id: 'current-account',
      accountId: 'acc-current',
      isActive: true,
    };
    let globalAuthFile = currentAuthFile;
    mockGetActiveAccount.mockResolvedValue(previousActiveAccount);
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [
        {
          pid: 100,
          ppid: 10,
          startedAt: 1,
          command: '/usr/bin/code',
          codexHome: null,
          kind: 'editor',
        },
      ],
      inspectionFailed: false,
    });
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(targetAuthFile),
      refreshedAuthFile: null,
    });

    const activation = await new CodexAdapter().activateAccount(targetAccount.id, {
      transaction: { transactionId: 'transaction-1' },
    });

    expect(activation.deferredUntilIdeRestart).toBe(false);
    expect(globalAuthFile).toBe(targetAuthFile);
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledTimes(1);
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalled();
    expect(mockSetActiveIfCurrentMatches).toHaveBeenCalledWith(
      targetAccount.id,
      previousActiveAccount.id,
      expect.objectContaining({ reason: 'direct_activation' }),
    );
  });

  it('rolls back direct activation when the committed global auth fails the final live probe', async () => {
    const previousActiveAccount = {
      ...targetAccount,
      id: 'current-account',
      accountId: 'acc-current',
    };
    let globalAuthFile: CodexAuthFile | null = currentAuthFile;
    mockGetActiveAccount.mockResolvedValue(previousActiveAccount);
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile
      .mockResolvedValueOnce({
        status: createRuntimeStatus(targetAuthFile),
        refreshedAuthFile: null,
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(targetAuthFile, 'requires_login'),
        refreshedAuthFile: null,
        authError: 'token_invalidated',
      });

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'CODEX_ACTIVATION_AUTH_PROBE_FAILED',
    );

    expect(mockWriteCodexAuthFile).toHaveBeenNthCalledWith(1, targetAuthFile, runtime.authFilePath);
    expect(mockWriteCodexAuthFile).toHaveBeenNthCalledWith(
      2,
      currentAuthFile,
      runtime.authFilePath,
    );
    expect(globalAuthFile).toBe(currentAuthFile);
    expect(mockSetActiveIfCurrentMatches).toHaveBeenCalledWith(
      targetAccount.id,
      previousActiveAccount.id,
      expect.objectContaining({
        reason: 'direct_activation',
      }),
    );
    expect(mockSetActiveIfCurrentMatches).toHaveBeenCalledWith(
      previousActiveAccount.id,
      targetAccount.id,
      expect.objectContaining({
        reason: 'direct_activation_failed_probe_rollback',
      }),
    );
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: targetAccount.id,
        snapshot: expect.objectContaining({
          session: expect.objectContaining({
            state: 'requires_login',
          }),
        }),
        authOperationReason: 'activation_failed_post_commit_probe',
      }),
    );
  });

  it('keeps a fresher same-identity global auth during direct activation', async () => {
    mockReadAuthFile.mockResolvedValue(olderTargetAuthFile);
    mockReadCodexAuthFile.mockReturnValue(fresherGlobalTargetAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );

    const activation = await new CodexAdapter().activateAccount(targetAccount.id);

    expect(activation.deferredUntilIdeRestart).toBe(false);
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: targetAccount.id,
        authFile: olderTargetAuthFile,
        makeActive: false,
      }),
    );
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: targetAccount.id,
        authFile: fresherGlobalTargetAuthFile,
        makeActive: false,
      }),
    );
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        authFile: fresherGlobalTargetAuthFile,
        codexHomePath: runtime.storagePath,
        writeAuthFile: false,
        refreshToken: false,
      }),
    );
    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
  });

  it('does not activate or downgrade when a fresher global auth fails readiness', async () => {
    mockReadAuthFile.mockResolvedValue(olderTargetAuthFile);
    mockReadCodexAuthFile.mockReturnValue(fresherGlobalTargetAuthFile);
    mockProbeRuntimeStatusFromAuthFile
      .mockResolvedValueOnce({
        status: createRuntimeStatus(olderTargetAuthFile),
        refreshedAuthFile: null,
      })
      .mockResolvedValueOnce({
        status: createRuntimeStatus(fresherGlobalTargetAuthFile, 'requires_login'),
        refreshedAuthFile: null,
      });

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'CODEX_GLOBAL_AUTH_REQUIRES_LOGIN',
    );

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalledWith(null);
  });

  it('writes target auth when it is fresher than the same-identity global auth', async () => {
    const fresherTargetAuthFile: CodexAuthFile = {
      ...targetAuthFile,
      tokens: {
        ...targetAuthFile.tokens!,
        access_token: 'target-access-fresh',
        refresh_token: 'target-refresh-fresh',
      },
      last_refresh: '2026-05-31T13:00:00.000Z',
    };
    mockReadAuthFile.mockResolvedValue(fresherTargetAuthFile);
    let globalAuthFile: CodexAuthFile | null = fresherGlobalTargetAuthFile;
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );

    await new CodexAdapter().activateAccount(targetAccount.id);

    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(
      fresherTargetAuthFile,
      runtime.authFilePath,
    );
    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
  });

  it('does not roll back global auth when setActive fails after keeping fresher global auth', async () => {
    const storeError = new Error('store active failed');
    mockReadAuthFile.mockResolvedValue(olderTargetAuthFile);
    mockReadCodexAuthFile.mockReturnValue(fresherGlobalTargetAuthFile);
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );
    mockSetActive.mockRejectedValue(storeError);

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'store active failed',
    );

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockRemoveCodexAuthFile).not.toHaveBeenCalled();
  });

  it('rolls back direct activation to the previous global auth when setActive fails', async () => {
    let globalAuthFile: CodexAuthFile | null = currentAuthFile;
    const storeError = new Error('store active failed');
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );
    mockSetActive.mockRejectedValue(storeError);

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'store active failed',
    );

    expect(mockWriteCodexAuthFile).toHaveBeenNthCalledWith(1, targetAuthFile, runtime.authFilePath);
    expect(mockWriteCodexAuthFile).toHaveBeenNthCalledWith(
      2,
      currentAuthFile,
      runtime.authFilePath,
    );
    expect(mockRemoveCodexAuthFile).not.toHaveBeenCalled();
    expect(globalAuthFile).toBe(currentAuthFile);
  });

  it('removes the target auth when direct activation fails and no previous global auth existed', async () => {
    let globalAuthFile: CodexAuthFile | null = null;
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockRemoveCodexAuthFile.mockImplementation(() => {
      globalAuthFile = null;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );
    mockSetActive.mockRejectedValue(new Error('store active failed'));

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'store active failed',
    );

    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(targetAuthFile, runtime.authFilePath);
    expect(mockRemoveCodexAuthFile).toHaveBeenCalledWith(runtime.authFilePath);
    expect(globalAuthFile).toBeNull();
  });

  it('does not overwrite external auth changes while rolling back direct activation', async () => {
    const externalAuthFile: CodexAuthFile = {
      ...currentAuthFile,
      tokens: {
        ...currentAuthFile.tokens!,
        account_id: 'acc-external',
        access_token: 'external-access',
      },
    };
    let globalAuthFile: CodexAuthFile | null = currentAuthFile;
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );
    mockSetActive.mockImplementation(async () => {
      globalAuthFile = externalAuthFile;
      throw new Error('store active failed');
    });

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'store active failed',
    );

    expect(mockWriteCodexAuthFile).toHaveBeenCalledTimes(1);
    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(targetAuthFile, runtime.authFilePath);
    expect(mockRemoveCodexAuthFile).not.toHaveBeenCalled();
    expect(globalAuthFile).toBe(externalAuthFile);
  });

  it('does not activate the store when target auth write verification fails', async () => {
    let globalAuthFile: CodexAuthFile | null = currentAuthFile;
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation(() => {
      globalAuthFile = null;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );

    await expect(new CodexAdapter().activateAccount(targetAccount.id)).rejects.toThrow(
      'CODEX_GLOBAL_AUTH_WRITE_VERIFY_FAILED',
    );

    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalledWith(null);
  });

  it('does not roll back direct activation when pending cleanup fails after setActive succeeds', async () => {
    let globalAuthFile: CodexAuthFile | null = currentAuthFile;
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );
    mockWritePendingCodexActivation.mockImplementation(async (value: unknown) => {
      if (value === null) {
        throw new Error('pending cleanup failed');
      }
    });

    const activation = await new CodexAdapter().activateAccount(targetAccount.id);

    expect(activation.deferredUntilIdeRestart).toBe(false);
    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
    expect(mockWriteCodexAuthFile).toHaveBeenCalledTimes(1);
    expect(mockRemoveCodexAuthFile).not.toHaveBeenCalled();
    expect(globalAuthFile).toBe(targetAuthFile);
  });

  it('keeps pending activation untouched while the original VS Code app-server is still alive', async () => {
    const blocker = {
      pid: 100,
      ppid: 10,
      startedAt: 1000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [blocker],
      appliedAt: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [blocker],
      inspectionFailed: false,
    });

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockSyncActiveCodexAccountQuotaOnly).toHaveBeenCalledWith({
      runtime,
      account: targetAccount,
      authFile: targetAuthFile,
    });
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalled();
  });

  it('uses quota-only sync in the busy status branch without token refresh', async () => {
    const quotaStatus = createRuntimeStatus(targetAuthFile);
    quotaStatus.quota = {
      ...quotaStatus.quota!,
      primary: {
        usedPercent: 35,
        resetsAt: null,
        windowDurationMins: 300,
      },
    };
    const quotaAccount = {
      ...targetAccount,
      snapshot: {
        session: quotaStatus.session,
        quota: quotaStatus.quota,
        quotaByLimitId: quotaStatus.quotaByLimitId,
        lastUpdatedAt: 999,
      },
    };
    mockSyncActiveCodexAccountQuotaOnly.mockResolvedValue({
      account: quotaAccount,
      didAttempt: true,
      didUpdate: true,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [
        {
          pid: 100,
          ppid: 10,
          startedAt: 1000,
          command: 'codex app-server',
          codexHome: null,
          kind: 'vscode-extension' as const,
        },
      ],
      inspectionFailed: false,
    });

    const status = await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockSyncActiveCodexAccountQuotaOnly).toHaveBeenCalledWith({
      runtime,
      account: targetAccount,
      authFile: targetAuthFile,
    });
    expect(mockProbeRuntimeStatusFromAuthFile).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(status.liveAccountIdentityKey).toBeNull();
    expect(status.quota?.primary?.usedPercent).toBe(35);
    expect(status.fromCache).toBe(false);
    expect(mockWriteCachedStatus).toHaveBeenCalledWith(status);
  });

  it('stages pending auth when the VS Code app-server generation changes', async () => {
    const oldBlocker = {
      pid: 100,
      ppid: 10,
      startedAt: 1000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    const newBlocker = {
      ...oldBlocker,
      pid: 101,
      startedAt: 2000,
    };
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [oldBlocker],
      appliedAt: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [newBlocker],
      inspectionFailed: false,
    });
    let globalAuthFile: CodexAuthFile | null = currentAuthFile;
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(targetAuthFile),
      refreshedAuthFile: refreshedTargetAuthFile,
    });

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(targetAuthFile, runtime.authFilePath);
    expect(mockWritePendingCodexActivation).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeId: runtime.id,
        recordId: targetAccount.id,
        requestedAt: 10,
        blockedProcesses: [newBlocker],
        appliedAt: expect.any(Number),
        appliedAuthFingerprint: getTestCodexAuthFingerprint(targetAuthFile),
        appliedAuthIdentityKey: targetAccount.accountId,
        appliedAuthMtimeMs: null,
      }),
    );
    const pendingWritePayload = mockWritePendingCodexActivation.mock.calls.at(-1)?.[0];
    expect(JSON.stringify(pendingWritePayload)).not.toContain('target-access');
    expect(JSON.stringify(pendingWritePayload)).not.toContain('target-refresh');
    expect(JSON.stringify(pendingWritePayload)).not.toContain('target-id');
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it('stages pending activation without downgrading fresher same-identity global auth', async () => {
    const oldBlocker = {
      pid: 100,
      ppid: 10,
      startedAt: 1000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    const newBlocker = {
      ...oldBlocker,
      pid: 101,
      startedAt: 2000,
    };
    mockReadAuthFile.mockResolvedValue(olderTargetAuthFile);
    mockReadCodexAuthFile.mockReturnValue(fresherGlobalTargetAuthFile);
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [oldBlocker],
      appliedAt: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [newBlocker],
      inspectionFailed: false,
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: targetAccount.id,
        authFile: fresherGlobalTargetAuthFile,
        makeActive: false,
      }),
    );
    expect(mockWritePendingCodexActivation).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeId: runtime.id,
        recordId: targetAccount.id,
        requestedAt: 10,
        blockedProcesses: [newBlocker],
        appliedAt: expect.any(Number),
        appliedAuthFingerprint: getTestCodexAuthFingerprint(fresherGlobalTargetAuthFile),
        appliedAuthIdentityKey: targetAccount.accountId,
        appliedAuthMtimeMs: null,
      }),
    );
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it('rolls back staged pending auth when applied pending state cannot be written', async () => {
    const oldBlocker = {
      pid: 100,
      ppid: 10,
      startedAt: 1000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    const newBlocker = {
      ...oldBlocker,
      pid: 101,
      startedAt: 2000,
    };
    let globalAuthFile: CodexAuthFile | null = currentAuthFile;
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [oldBlocker],
      appliedAt: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [newBlocker],
      inspectionFailed: false,
    });
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue({
      status: createRuntimeStatus(targetAuthFile),
      refreshedAuthFile: refreshedTargetAuthFile,
    });
    mockWritePendingCodexActivation.mockRejectedValue(new Error('pending write failed'));

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockWriteCodexAuthFile).toHaveBeenNthCalledWith(1, targetAuthFile, runtime.authFilePath);
    expect(mockWriteCodexAuthFile).toHaveBeenNthCalledWith(
      2,
      currentAuthFile,
      runtime.authFilePath,
    );
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(globalAuthFile).toBe(currentAuthFile);
  });

  it('finalizes a staged pending activation after a newer app-server generation starts', async () => {
    const blocker = {
      pid: 101,
      ppid: 10,
      startedAt: 2000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [],
      appliedAt: 1000,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [blocker],
      inspectionFailed: false,
    });
    mockReadCodexAuthFile.mockReturnValue(targetAuthFile);

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
    expect(mockWritePendingCodexActivation).toHaveBeenCalledWith(null);
  });

  it('heals the store from fresher global auth while finalizing pending activation', async () => {
    const blocker = {
      pid: 101,
      ppid: 10,
      startedAt: 2000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    mockReadAuthFile.mockResolvedValue(olderTargetAuthFile);
    mockReadCodexAuthFile.mockReturnValue(fresherGlobalTargetAuthFile);
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [],
      appliedAt: 1000,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [blocker],
      inspectionFailed: false,
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile: null,
      }),
    );

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockUpsertAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        existingId: targetAccount.id,
        authFile: fresherGlobalTargetAuthFile,
        makeActive: false,
      }),
    );
    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
    expect(mockWritePendingCodexActivation).toHaveBeenCalledWith(null);
  });

  it('finalizes a staged pending activation with missing startedAt after blocker generation changes and auth marker matches', async () => {
    const oldBlocker = {
      pid: 100,
      ppid: 10,
      startedAt: null,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    const newBlocker = {
      ...oldBlocker,
      pid: 101,
    };
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [oldBlocker],
      appliedAt: 1000,
      appliedAuthFingerprint: getTestCodexAuthFingerprint(targetAuthFile),
      appliedAuthIdentityKey: targetAccount.accountId,
      appliedAuthMtimeMs: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [newBlocker],
      inspectionFailed: false,
    });
    mockReadCodexAuthFile.mockReturnValue(targetAuthFile);

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
    expect(mockWritePendingCodexActivation).toHaveBeenCalledWith(null);
  });

  it('does not finalize a staged pending activation with missing startedAt while the same blocker is alive', async () => {
    const blocker = {
      pid: 100,
      ppid: 10,
      startedAt: null,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [blocker],
      appliedAt: 1000,
      appliedAuthFingerprint: getTestCodexAuthFingerprint(targetAuthFile),
      appliedAuthIdentityKey: targetAccount.accountId,
      appliedAuthMtimeMs: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [blocker],
      inspectionFailed: false,
    });
    mockReadCodexAuthFile.mockReturnValue(targetAuthFile);

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalledWith(null);
  });

  it('does not finalize a staged pending activation when the auth marker mtime changed', async () => {
    const blocker = {
      pid: 101,
      ppid: 10,
      startedAt: 2000,
      command: '/home/test/.vscode/extensions/openai.chatgpt/bin/codex app-server',
      codexHome: null,
      kind: 'vscode-extension' as const,
    };
    const statSpy = vi.spyOn(fs, 'statSync').mockReturnValue({
      mtimeMs: 2000,
    } as fs.Stats);
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [],
      appliedAt: 1000,
      appliedAuthFingerprint: getTestCodexAuthFingerprint(targetAuthFile),
      appliedAuthIdentityKey: targetAccount.accountId,
      appliedAuthMtimeMs: 1000,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [blocker],
      inspectionFailed: false,
    });
    mockReadCodexAuthFile.mockReturnValue(targetAuthFile);

    try {
      await new CodexAdapter().getCurrentStatus({ refresh: true });
    } finally {
      statSpy.mockRestore();
    }

    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalledWith(null);
  });

  it('does not finalize a staged pending activation after repeated process inspect failures', async () => {
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [],
      appliedAt: 1000,
      appliedAuthFingerprint: getTestCodexAuthFingerprint(targetAuthFile),
      appliedAuthIdentityKey: targetAccount.accountId,
      appliedAuthMtimeMs: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [],
      inspectionFailed: true,
    });
    mockReadCodexAuthFile.mockReturnValue(targetAuthFile);

    await new CodexAdapter().getCurrentStatus({ refresh: true });
    await new CodexAdapter().getCurrentStatus({ refresh: true });
    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalled();
  });

  it('does not finalize an unstaged pending activation after repeated inspect failures when global auth already matches target', async () => {
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [],
      appliedAt: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [],
      inspectionFailed: true,
    });
    mockReadCodexAuthFile.mockReturnValue(targetAuthFile);

    await new CodexAdapter().getCurrentStatus({ refresh: true });
    await new CodexAdapter().getCurrentStatus({ refresh: true });
    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalled();
  });

  it('does not finalize after repeated process inspect failures when global auth belongs to another identity', async () => {
    mockReadPendingCodexActivation.mockResolvedValue({
      runtimeId: runtime.id,
      recordId: targetAccount.id,
      requestedAt: 10,
      blockedProcesses: [],
      appliedAt: 1000,
      appliedAuthFingerprint: getTestCodexAuthFingerprint(targetAuthFile),
      appliedAuthIdentityKey: targetAccount.accountId,
      appliedAuthMtimeMs: null,
    });
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [],
      inspectionFailed: true,
    });
    mockReadCodexAuthFile.mockReturnValue(currentAuthFile);

    await new CodexAdapter().getCurrentStatus({ refresh: true });
    await new CodexAdapter().getCurrentStatus({ refresh: true });
    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockWritePendingCodexActivation).not.toHaveBeenCalledWith(null);
  });

  it('flushes pending activation when global Codex is no longer running', async () => {
    let globalAuthFile = currentAuthFile;
    mockReadPendingCodexActivation
      .mockResolvedValueOnce({
        runtimeId: runtime.id,
        recordId: targetAccount.id,
        requestedAt: 10,
      })
      .mockResolvedValue(null);
    mockReadCodexAuthFile.mockImplementation(() => globalAuthFile);
    mockWriteCodexAuthFile.mockImplementation((authFile: CodexAuthFile) => {
      globalAuthFile = authFile;
    });
    mockProbeRuntimeStatusFromAuthFile.mockImplementation(
      async ({ authFile }: { authFile: CodexAuthFile }) => ({
        status: createRuntimeStatus(authFile),
        refreshedAuthFile:
          authFile.tokens?.account_id === targetAuthFile.tokens?.account_id
            ? refreshedTargetAuthFile
            : null,
      }),
    );

    await new CodexAdapter().getCurrentStatus({ refresh: true });

    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(targetAuthFile, runtime.authFilePath);
    expect(mockSetActive).toHaveBeenCalledWith(targetAccount.id);
    expect(mockWritePendingCodexActivation).toHaveBeenCalledWith(null);
  });

  it('removes local login partition storage when a Codex account is deleted', async () => {
    mockRemoveCodexLoginPartition.mockReturnValue('persist:quotawing-target');

    await new CodexAdapter().deleteAccount(targetAccount.id);

    expect(mockRemoveAccount).toHaveBeenCalledWith(targetAccount.id);
    expect(mockRemoveCodexLoginPartition).toHaveBeenCalledWith(targetAccount.accountId);
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith('persist:quotawing-target');
  });
});
