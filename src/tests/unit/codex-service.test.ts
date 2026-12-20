import { beforeEach, describe, expect, it, vi } from 'vitest';

const { adapter, loginSessions, checkCredentialStorage } = vi.hoisted(() => ({
  adapter: {
    getInstallationStatus: vi.fn(),
    getCurrentStatus: vi.fn(),
    listAccounts: vi.fn(),
    refreshAccount: vi.fn(),
    refreshAllAccounts: vi.fn(),
    refreshActiveAccount: vi.fn(),
    activateAccount: vi.fn(),
    deleteAccount: vi.fn(),
  },
  loginSessions: {
    start: vi.fn(),
    startDeviceCode: vi.fn(),
    complete: vi.fn(),
    cancel: vi.fn(),
  },
  checkCredentialStorage: vi.fn(),
}));

vi.mock('../../codex/codexAdapter', () => ({
  CodexAdapter: class {
    constructor() {
      return adapter;
    }
  },
}));

vi.mock('../../codex/codexLoginSessionService', () => ({
  CodexLoginSessionService: loginSessions,
}));

vi.mock('../../utils/security', () => ({ checkCredentialStorage }));

describe('CodexService Codex facade', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    checkCredentialStorage.mockResolvedValue(undefined);
  });

  it('observes activation before credential preflight finishes and after it fails', async () => {
    const credential = Promise.withResolvers<void>();
    checkCredentialStorage.mockReturnValueOnce(credential.promise);
    const { CodexService } = await import('../../codex/service');
    const request = { accountId: 'target-preflight', transactionId: 'tx-preflight' };
    const activation = CodexService.activateCodexAccount(request.accountId, request.transactionId);
    await expect(CodexService.getCodexActivationStatus(request)).resolves.toEqual({
      ...request,
      state: 'pending',
    });
    expect(adapter.listAccounts).not.toHaveBeenCalled();
    credential.reject(new Error('CODEX_ACCOUNT_STORE_UNAVAILABLE'));
    await expect(activation).rejects.toThrow('CODEX_ACCOUNT_STORE_UNAVAILABLE');
    await expect(CodexService.getCodexActivationStatus(request)).resolves.toEqual({
      ...request,
      state: 'failed',
      errorCode: 'CODEX_ACCOUNT_STORE_UNAVAILABLE',
    });
    expect(adapter.activateAccount).not.toHaveBeenCalled();
  });

  it('uses Codex implicitly for status and refresh', async () => {
    const status = { lastUpdatedAt: 1 };
    adapter.getCurrentStatus.mockResolvedValue(status);
    const { CodexService } = await import('../../codex/service');

    await expect(CodexService.getCurrentStatus({ refresh: false })).resolves.toMatchObject({
      ...status,
      accountBridge: { state: 'idle' },
    });
    await expect(CodexService.refreshCurrentStatus()).resolves.toMatchObject({
      ...status,
      accountBridge: { state: 'idle' },
    });
    expect(adapter.getCurrentStatus).toHaveBeenNthCalledWith(1, { refresh: false });
    expect(adapter.getCurrentStatus).toHaveBeenNthCalledWith(2, { refresh: true });
  });

  it('delegates Codex account CRUD without a target parameter', async () => {
    const accounts = [{ id: 'codex-1' }];
    adapter.listAccounts.mockResolvedValue(accounts);
    adapter.deleteAccount.mockResolvedValue(undefined);
    const { CodexService } = await import('../../codex/service');

    await expect(CodexService.listCodexAccounts()).resolves.toBe(accounts);
    await CodexService.deleteCodexAccount('codex-1');
    expect(adapter.deleteAccount).toHaveBeenCalledWith('codex-1');
  });

  it('renderer statusundan süreç ayrıntısı ve auth işaretlerini çıkarır', async () => {
    adapter.getCurrentStatus.mockResolvedValue({
      lastUpdatedAt: 1,
      pendingRuntimeApply: {
        runtimeId: 'global-local',
        recordId: 'record-1',
        requestedAt: 1,
        blockedProcesses: [
          {
            pid: 42,
            ppid: 1,
            startedAt: 1,
            command: '/secret/path/codex app-server --token secret',
            codexHome: '/secret/path',
            kind: 'global',
          },
        ],
        appliedAuthFingerprint: 'auth-hash-sentinel',
        appliedAuthIdentityKey: 'identity-sentinel',
      },
    });
    const { CodexService } = await import('../../codex/service');

    const status = await CodexService.getCurrentStatus();
    const serialized = JSON.stringify(status.pendingRuntimeApply);

    expect(serialized).not.toContain('/secret/path');
    expect(serialized).not.toContain('auth-hash-sentinel');
    expect(serialized).not.toContain('identity-sentinel');
    expect(serialized).not.toContain('"pid"');
  });

  it('delegates Codex login sessions', async () => {
    loginSessions.start.mockResolvedValue({ sessionId: 'login-1' });
    const { CodexService } = await import('../../codex/service');

    await CodexService.startCodexLogin({ accountId: 'codex-1' });
    expect(checkCredentialStorage).toHaveBeenCalledTimes(1);
    expect(loginSessions.start).toHaveBeenCalledWith({ accountId: 'codex-1' });
  });
});
