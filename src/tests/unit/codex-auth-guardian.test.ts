import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockGetActiveAccount,
  mockReadStoredAuthFile,
  mockReplaceStoredAuthFile,
  mockUpdateSnapshot,
  mockReadCodexAuthFile,
  mockWriteCodexAuthFile,
  mockTraceCodexDiagnosticEvent,
  mockGetResolvedCodexWorkspace,
  mockGetPreferredPersistedWorkspace,
  mockCreateReloginRequiredSnapshot,
  mockGetExternalGlobalCodexRuntimeState,
  mockCreateGlobalCodexRuntimeEnvironment,
  mockProbeRuntimeStatusFromAuthFile,
  mockTryRecoverCodexAuthFromLoginPartition,
} = vi.hoisted(() => ({
  mockGetActiveAccount: vi.fn(),
  mockReadStoredAuthFile: vi.fn(),
  mockReplaceStoredAuthFile: vi.fn(),
  mockUpdateSnapshot: vi.fn(),
  mockReadCodexAuthFile: vi.fn(),
  mockWriteCodexAuthFile: vi.fn(),
  mockTraceCodexDiagnosticEvent: vi.fn(),
  mockGetResolvedCodexWorkspace: vi.fn(),
  mockGetPreferredPersistedWorkspace: vi.fn(),
  mockCreateReloginRequiredSnapshot: vi.fn(),
  mockGetExternalGlobalCodexRuntimeState: vi.fn(),
  mockCreateGlobalCodexRuntimeEnvironment: vi.fn(),
  mockProbeRuntimeStatusFromAuthFile: vi.fn(),
  mockTryRecoverCodexAuthFromLoginPartition: vi.fn(),
}));

vi.mock('@/codex/codexAdapter/pendingActivation', () => ({
  readPendingCodexActivation: vi.fn(async () => null),
}));

vi.mock('@/codex/codexAccountStore', () => ({
  CodexAccountStore: {
    getActiveAccount: mockGetActiveAccount,
    readAuthFile: mockReadStoredAuthFile,
    replaceAuthFile: mockReplaceStoredAuthFile,
    updateSnapshot: mockUpdateSnapshot,
  },
}));

vi.mock('@/codex/codexAuth', () => ({
  decodeJwtClaims: vi.fn(() => null),
  getCodexEmailHint: vi.fn(() => 'user@example.com'),
  getCodexPlanTypeHint: vi.fn(() => null),
  readCodexAuthFile: mockReadCodexAuthFile,
  writeCodexAuthFile: mockWriteCodexAuthFile,
}));

vi.mock('@/codex/codexAdapter/accountIdentity', () => ({
  getPreferredCodexEmail: vi.fn(() => 'user@example.com'),
  getResolvedCodexWorkspace: mockGetResolvedCodexWorkspace,
  getPreferredPersistedWorkspace: mockGetPreferredPersistedWorkspace,
}));

vi.mock('@/codex/codexAdapter/accountPool', () => ({
  createReloginRequiredSnapshot: mockCreateReloginRequiredSnapshot,
}));

vi.mock('@/codex/codexAdapter/processState', () => ({
  getExternalGlobalCodexRuntimeState: mockGetExternalGlobalCodexRuntimeState,
}));

vi.mock('@/codex/codexAdapter/runtimeEnvironment', () => ({
  createGlobalCodexRuntimeEnvironment: mockCreateGlobalCodexRuntimeEnvironment,
}));

vi.mock('@/codex/codexAdapter/status', () => ({
  probeRuntimeStatusFromAuthFile: mockProbeRuntimeStatusFromAuthFile,
}));

vi.mock('@/codex/codexPartitionRecovery', () => ({
  tryRecoverCodexAuthFromLoginPartition: mockTryRecoverCodexAuthFromLoginPartition,
}));

vi.mock('@/codex/codexDiagnosticsTrace', () => ({
  hashCodexTraceValue: vi.fn((value: string | null | undefined) =>
    value ? `hash-${value.length}` : null,
  ),
  traceCodexDiagnosticEvent: mockTraceCodexDiagnosticEvent,
}));

import {
  evaluateAndRepairCodexAuthFile,
  resetCodexAuthGuardianForTesting,
} from '@/codex/codexAuthGuardian';
import { resetCodexAuthOperationLockForTesting } from '@/codex/codexAuthOperationLock';
import type { CodexAccountRecord, CodexAuthFile, CodexWorkspaceSummary } from '@/codex/types';
import type { CodexRuntimeEnvironment } from '@/codex/codexAdapter/types';

const authPath = '/tmp/quotawing-auth-guardian/auth.json';
const fakeRuntime: CodexRuntimeEnvironment = {
  id: 'global-local',
  displayName: 'Codex',
  installation: {
    platformSupported: true,
    available: true,
    reason: 'ready',
    idePath: '/usr/bin/codex',
    ideVersion: null,
    extensionPath: null,
    extensionVersion: null,
    codexCliPath: '/usr/bin/codex',
    extensionId: null,
  },
  authFilePath: authPath,
  stateDbPath: null,
  storagePath: '/tmp/quotawing-auth-guardian',
  authLastUpdatedAt: null,
  extensionStateUpdatedAt: null,
  codexCliExecutionPath: '/usr/bin/codex',
};
const teamWorkspace: CodexWorkspaceSummary = {
  id: 'team-1',
  title: 'Team One',
  role: null,
  isDefault: false,
};

function createAuthFile(accountId = 'account-1'): CodexAuthFile {
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      account_id: accountId,
      access_token: 'raw-access-token',
      refresh_token: 'raw-refresh-token',
      id_token: 'raw-id-token',
    },
    last_refresh: '2026-06-05T10:00:00.000Z',
  };
}

function createAccount(overrides?: Partial<CodexAccountRecord>): CodexAccountRecord {
  return {
    id: 'record-1',
    email: 'user@example.com',
    label: null,
    accountId: 'account-1',
    authMode: 'chatgpt',
    workspace: null,
    isActive: true,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 1,
    lastRefreshedAt: null,
    snapshot: null,
    ...overrides,
  };
}

function createReadyProbeResult(authFile: CodexAuthFile | null = null) {
  return {
    status: {
      session: {
        state: 'ready',
      },
      liveAccountIdentityKey: 'account-1',
    },
    refreshedAuthFile: authFile,
    authError: null,
  };
}

function createRequiresLoginProbeResult(errorMessage = 'token_revoked') {
  return {
    status: {
      session: {
        state: 'requires_login',
      },
      liveAccountIdentityKey: 'account-1',
    },
    refreshedAuthFile: null,
    authError: errorMessage,
  };
}

function createReloginSnapshot() {
  return {
    session: {
      state: 'requires_login' as const,
      accountType: 'chatgpt' as const,
      authMode: 'chatgpt' as const,
      email: 'user@example.com',
      planType: null,
      requiresOpenaiAuth: true,
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt: 1_000,
    },
    quota: null,
    quotaByLimitId: null,
    lastUpdatedAt: 1_000,
  };
}

describe('CodexAuthGuardian', () => {
  beforeEach(() => {
    mockGetActiveAccount.mockReset();
    mockReadStoredAuthFile.mockReset();
    mockReplaceStoredAuthFile.mockReset();
    mockUpdateSnapshot.mockReset();
    mockReadCodexAuthFile.mockReset();
    mockWriteCodexAuthFile.mockReset();
    mockTraceCodexDiagnosticEvent.mockClear();
    mockGetResolvedCodexWorkspace.mockReset();
    mockGetPreferredPersistedWorkspace.mockReset();
    mockCreateReloginRequiredSnapshot.mockReset();
    mockGetExternalGlobalCodexRuntimeState.mockReset();
    mockCreateGlobalCodexRuntimeEnvironment.mockReset();
    mockProbeRuntimeStatusFromAuthFile.mockReset();
    mockTryRecoverCodexAuthFromLoginPartition.mockReset();
    resetCodexAuthGuardianForTesting();
    resetCodexAuthOperationLockForTesting();
    mockReplaceStoredAuthFile.mockResolvedValue(undefined);
    mockUpdateSnapshot.mockResolvedValue(undefined);
    mockCreateReloginRequiredSnapshot.mockReturnValue(createReloginSnapshot());
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: false,
      blockers: [],
      inspectionFailed: false,
    });
    mockCreateGlobalCodexRuntimeEnvironment.mockReturnValue(fakeRuntime);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue(createReadyProbeResult());
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(null);
    mockGetPreferredPersistedWorkspace.mockImplementation(
      (input: {
        derivedWorkspace: CodexWorkspaceSummary | null;
        existingWorkspace?: CodexWorkspaceSummary | null;
      }) => input.derivedWorkspace ?? input.existingWorkspace ?? null,
    );
    mockGetResolvedCodexWorkspace.mockReturnValue(null);
  });

  it('restores missing auth.json from the active account stored auth', async () => {
    const storedAuth = createAuthFile();
    mockReadCodexAuthFile
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(storedAuth);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(storedAuth);

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.missing',
      now: 1_000,
    });

    expect(result.status).toBe('restored');
    expect(result.restored).toBe(true);
    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(storedAuth, authPath);
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledTimes(2);
    expect(mockReplaceStoredAuthFile).toHaveBeenCalledWith(
      'record-1',
      storedAuth,
      expect.objectContaining({ operationType: 'repair' }),
    );
    expect(mockReadCodexAuthFile).toHaveBeenCalledTimes(3);
  });

  it('restores corrupt auth.json when it cannot be parsed', async () => {
    const storedAuth = createAuthFile();
    mockReadCodexAuthFile
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(storedAuth);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(storedAuth);

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.corrupt',
      now: 1_000,
    });

    expect(result.status).toBe('restored');
    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(storedAuth, authPath);
  });

  it('persists a healthy global auth file when it belongs to the active account', async () => {
    const baseAuth = createAuthFile();
    const rotatedGlobalAuth = {
      ...baseAuth,
      tokens: {
        ...baseAuth.tokens!,
        access_token: 'raw-rotated-access-token',
        refresh_token: 'raw-rotated-refresh-token',
      },
      last_refresh: '2026-06-06T10:00:00.000Z',
    };
    mockReadCodexAuthFile.mockReturnValue(rotatedGlobalAuth);
    mockGetActiveAccount.mockResolvedValue(createAccount());

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.valid-active-global',
      now: 1_000,
    });

    expect(result.status).toBe('synced');
    expect(result.restored).toBe(false);
    expect(mockReplaceStoredAuthFile).toHaveBeenCalledWith(
      'record-1',
      rotatedGlobalAuth,
      expect.objectContaining({ operationType: 'refresh' }),
    );
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('does not persist a valid global auth file when it belongs to another account', async () => {
    mockReadCodexAuthFile.mockReturnValue(createAuthFile('other-account'));
    mockGetActiveAccount.mockResolvedValue(createAccount());

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.valid',
      now: 1_000,
    });

    expect(result.status).toBe('conflict_requires_user_choice');
    expect(mockGetActiveAccount).toHaveBeenCalled();
    expect(mockReplaceStoredAuthFile).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('does not treat a requires_login active account global auth as healthy without a successful probe', async () => {
    const globalAuth = createAuthFile();
    const account = createAccount({ snapshot: createReloginSnapshot() });
    mockReadCodexAuthFile.mockReturnValue(globalAuth);
    mockGetActiveAccount.mockResolvedValue(account);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue(
      createRequiresLoginProbeResult('token_invalidated'),
    );

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.requires-login-global-invalid',
      now: 1_000,
    });

    expect(result.status).toBe('requires_login_after_all_recovery_failed');
    expect(mockProbeRuntimeStatusFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        authFile: globalAuth,
        codexHomePath: '/tmp/quotawing-auth-guardian',
        writeAuthFile: false,
        refreshToken: false,
      }),
    );
    expect(mockReplaceStoredAuthFile).not.toHaveBeenCalled();
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      'record-1',
      createReloginSnapshot(),
      expect.objectContaining({ reason: expect.stringMatching(/^guardian_/) }),
    );
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('skips restore when there is no active account', async () => {
    mockReadCodexAuthFile.mockReturnValue(null);
    mockGetActiveAccount.mockResolvedValue(null);

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.no-active',
      now: 1_000,
    });

    expect(result.status).toBe('no_active_account');
    expect(mockReadStoredAuthFile).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('marks the active account requires_login when stored auth is missing and recovery fails', async () => {
    mockReadCodexAuthFile.mockReturnValue(null);
    const account = createAccount();
    mockGetActiveAccount.mockResolvedValue(account);
    mockReadStoredAuthFile.mockResolvedValue(null);

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.no-stored-auth',
      now: 1_000,
    });

    expect(result.status).toBe('requires_login_after_all_recovery_failed');
    expect(mockTryRecoverCodexAuthFromLoginPartition).toHaveBeenCalledWith({
      account,
      runtime: fakeRuntime,
    });
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      'record-1',
      createReloginSnapshot(),
      expect.objectContaining({ reason: expect.stringMatching(/^guardian_/) }),
    );
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('marks the active account requires_login when stored auth is unusable and recovery fails', async () => {
    mockReadCodexAuthFile.mockReturnValue(null);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue({
      ...createAuthFile(),
      tokens: null,
    });

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.unusable-stored-auth',
      now: 1_000,
    });

    expect(result.status).toBe('requires_login_after_all_recovery_failed');
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      'record-1',
      createReloginSnapshot(),
      expect.objectContaining({ reason: expect.stringMatching(/^guardian_/) }),
    );
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('does not attempt partition recovery when process observation failed', async () => {
    mockReadCodexAuthFile.mockReturnValue(null);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(null);
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [],
      inspectionFailed: true,
    });
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(createAuthFile());
    const result = await evaluateAndRepairCodexAuthFile({ authPath, reason: 'test.unknown' });
    expect(result.status).toBe('ignored_external_writer_active');
    expect(mockTryRecoverCodexAuthFromLoginPartition).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('does not write global auth while an external Codex writer is active', async () => {
    const storedAuth = createAuthFile();
    mockReadCodexAuthFile.mockReturnValue(null);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(storedAuth);
    mockGetExternalGlobalCodexRuntimeState.mockResolvedValue({
      isBusy: true,
      blockers: [
        {
          pid: 123,
          ppid: 1,
          startedAt: 10,
          command: 'codex app-server',
          codexHome: null,
          kind: 'global',
        },
      ],
      inspectionFailed: false,
    });

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.external-busy',
      now: 1_000,
    });

    expect(result.status).toBe('ignored_external_writer_active');
    expect(mockProbeRuntimeStatusFromAuthFile).not.toHaveBeenCalled();
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
  });

  it('recovers from the login partition when stored auth probe fails', async () => {
    const storedAuth = createAuthFile();
    const recoveredAuth = {
      ...createAuthFile(),
      tokens: {
        ...createAuthFile().tokens!,
        access_token: 'raw-recovered-access-token',
        refresh_token: 'raw-recovered-refresh-token',
      },
      last_refresh: '2026-06-06T10:00:00.000Z',
    };
    mockReadCodexAuthFile
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(recoveredAuth);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(storedAuth);
    mockProbeRuntimeStatusFromAuthFile
      .mockResolvedValueOnce(createRequiresLoginProbeResult())
      .mockResolvedValueOnce({ ...createReadyProbeResult(), refreshedAuthFile: recoveredAuth });
    mockTryRecoverCodexAuthFromLoginPartition.mockResolvedValue(recoveredAuth);

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.partition-recovery',
      now: 1_000,
    });

    expect(result.status).toBe('partition_recovered');
    expect(result.restored).toBe(true);
    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(recoveredAuth, authPath);
    expect(mockReplaceStoredAuthFile).toHaveBeenCalledWith(
      'record-1',
      recoveredAuth,
      expect.objectContaining({ operationType: 'repair' }),
    );
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
  });

  it('marks requires_login when stored auth probe and partition recovery fail', async () => {
    const storedAuth = createAuthFile();
    mockReadCodexAuthFile.mockReturnValue(null);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(storedAuth);
    mockProbeRuntimeStatusFromAuthFile.mockResolvedValue(createRequiresLoginProbeResult());

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.all-recovery-failed',
      now: 1_000,
    });

    expect(result.status).toBe('requires_login_after_all_recovery_failed');
    expect(mockTryRecoverCodexAuthFromLoginPartition).toHaveBeenCalled();
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      'record-1',
      createReloginSnapshot(),
      expect.objectContaining({ reason: expect.stringMatching(/^guardian_/) }),
    );
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('skips restore when stored auth identity does not match the active account', async () => {
    mockReadCodexAuthFile.mockReturnValue(null);
    mockGetActiveAccount.mockResolvedValue(createAccount({ workspace: teamWorkspace }));
    mockReadStoredAuthFile.mockResolvedValue(createAuthFile());
    mockGetResolvedCodexWorkspace.mockReturnValue({
      id: 'team-2',
      title: 'Team Two',
      role: null,
      isDefault: false,
    });

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.identity-mismatch',
      now: 1_000,
    });

    expect(result.status).toBe('identity_mismatch');
    expect(mockWriteCodexAuthFile).not.toHaveBeenCalled();
  });

  it('returns restore_failed without throwing when writing auth.json fails', async () => {
    const storedAuth = createAuthFile();
    mockReadCodexAuthFile.mockReturnValue(null);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(storedAuth);
    mockWriteCodexAuthFile.mockImplementation(() => {
      throw new Error('disk is read-only');
    });

    const result = await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.write-failed',
      now: 1_000,
    });

    expect(result.status).toBe('restore_failed');
    expect(result.errorMessage).toBe('disk is read-only');
    expect(mockWriteCodexAuthFile).toHaveBeenCalledWith(storedAuth, authPath);
  });

  it('does not put raw access or refresh tokens in trace payloads', async () => {
    const storedAuth = createAuthFile();
    mockReadCodexAuthFile
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(storedAuth);
    mockGetActiveAccount.mockResolvedValue(createAccount());
    mockReadStoredAuthFile.mockResolvedValue(storedAuth);

    await evaluateAndRepairCodexAuthFile({
      authPath,
      reason: 'test.trace-redaction',
      now: 1_000,
    });

    const tracePayload = JSON.stringify(mockTraceCodexDiagnosticEvent.mock.calls);
    expect(tracePayload).not.toContain('raw-access-token');
    expect(tracePayload).not.toContain('raw-refresh-token');
    expect(tracePayload).not.toContain('raw-id-token');
  });
});
