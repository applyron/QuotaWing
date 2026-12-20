import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockCancelChatGptLogin,
  mockClearCodexLoginBrowserPartition,
  mockCreateCodexClient,
  mockCreateCodexLoginPartitionName,
  mockDispose,
  mockFlushCodexLoginBrowserPartition,
  mockGetCodexAccount,
  mockGetCodexLoginPartition,
  mockLoginWindowClose,
  mockOpenCodexLoginBrowserWindow,
  mockPersistNewCodexAccountFromAuthFile,
  mockProbeCodexLoginBrowserPartitionHealth,
  mockSetCodexLoginPartition,
  mockStartChatGptDeviceCodeLogin,
  mockStartChatGptLogin,
  mockWaitForAuthFile,
  mockWaitForChatGptLoginCompletion,
} = vi.hoisted(() => ({
  mockCancelChatGptLogin: vi.fn(),
  mockClearCodexLoginBrowserPartition: vi.fn(),
  mockCreateCodexClient: vi.fn(),
  mockCreateCodexLoginPartitionName: vi.fn(),
  mockDispose: vi.fn(),
  mockFlushCodexLoginBrowserPartition: vi.fn(),
  mockGetCodexAccount: vi.fn(),
  mockGetCodexLoginPartition: vi.fn(),
  mockLoginWindowClose: vi.fn(),
  mockOpenCodexLoginBrowserWindow: vi.fn(),
  mockPersistNewCodexAccountFromAuthFile: vi.fn(),
  mockProbeCodexLoginBrowserPartitionHealth: vi.fn(),
  mockSetCodexLoginPartition: vi.fn(),
  mockStartChatGptDeviceCodeLogin: vi.fn(),
  mockStartChatGptLogin: vi.fn(),
  mockWaitForAuthFile: vi.fn(),
  mockWaitForChatGptLoginCompletion: vi.fn(),
}));

vi.mock('@/codex/codexLoginBrowserWindowService', () => ({
  clearCodexLoginBrowserPartition: mockClearCodexLoginBrowserPartition,
  flushCodexLoginBrowserPartition: mockFlushCodexLoginBrowserPartition,
  openCodexLoginBrowserWindow: mockOpenCodexLoginBrowserWindow,
  probeCodexLoginBrowserPartitionHealth: mockProbeCodexLoginBrowserPartitionHealth,
}));

vi.mock('@/codex/codexLoginPartitionStore', () => ({
  createCodexLoginPartitionName: mockCreateCodexLoginPartitionName,
  getCodexLoginPartition: mockGetCodexLoginPartition,
  setCodexLoginPartition: mockSetCodexLoginPartition,
}));

vi.mock('@/codex/codexAccountStore', () => ({
  CodexAccountStore: {
    getAccount: mockGetCodexAccount,
  },
}));

vi.mock('@/codex/codexAdapter/runtimeEnvironment', () => {
  const runtime = {
    id: 'global-local',
    displayName: 'Global Codex',
    installation: {
      available: true,
      reason: 'ready',
    },
    codexCliExecutionPath: '/usr/bin/codex',
  };

  return {
    createRuntimeSelection: () => ({
      runtimes: [runtime],
      activeRuntimeId: 'global-local',
      requiresRuntimeSelection: false,
    }),
    getActiveRuntimeOrThrow: () => runtime,
  };
});

vi.mock('@/codex/codexAdapter/status', () => ({
  createCodexClient: mockCreateCodexClient,
  waitForAuthFile: mockWaitForAuthFile,
}));

vi.mock('@/codex/codexAdapter/accountPool', () => ({
  persistNewCodexAccountFromAuthFile: mockPersistNewCodexAccountFromAuthFile,
}));

import {
  CodexLoginSessionService,
  LOGIN_TEMP_DIR_PREFIX,
  sweepStaleCodexLoginTempDirectories,
} from '@/codex/codexLoginSessionService';

const BROWSER_LOGIN_COMPLETE_TIMEOUT_MS = 10 * 60 * 1000;
const DEVICE_CODE_LOGIN_COMPLETE_TIMEOUT_MS = 15 * 60 * 1000;
const BROWSER_AUTH_URL =
  'https://auth.openai.com/oauth/authorize?client_id=codex&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback';

const AUTH_FILE = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  tokens: {
    id_token: 'id-token',
    access_token: 'access-token',
    refresh_token: 'refresh-token',
    account_id: 'account-1',
  },
  last_refresh: null,
};

const ACCOUNT = {
  id: 'account-row-1',
  email: 'codex@example.com',
  label: null,
  accountId: 'account-1',
  authMode: 'chatgpt',
  workspace: null,
  isActive: false,
  sortOrder: 0,
  createdAt: 1,
  updatedAt: 2,
  lastRefreshedAt: 3,
  snapshot: null,
};

describe('CodexLoginSessionService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStartChatGptLogin.mockResolvedValue({
      loginId: 'browser-login',
      authUrl: BROWSER_AUTH_URL,
    });
    mockStartChatGptDeviceCodeLogin.mockResolvedValue({
      loginId: 'device-login',
      verificationUrl: 'https://openai.com/device',
      userCode: 'ABCD-EFGH',
    });
    mockWaitForChatGptLoginCompletion.mockResolvedValue(undefined);
    mockCancelChatGptLogin.mockResolvedValue(undefined);
    mockDispose.mockResolvedValue(undefined);
    mockCreateCodexLoginPartitionName.mockImplementation(
      (seed: string) => `persist:quotawing-${seed}-mockhash00000000`,
    );
    mockOpenCodexLoginBrowserWindow.mockReturnValue({
      closed: new Promise(() => undefined),
      close: mockLoginWindowClose,
    });
    mockClearCodexLoginBrowserPartition.mockResolvedValue(undefined);
    mockFlushCodexLoginBrowserPartition.mockResolvedValue(undefined);
    mockProbeCodexLoginBrowserPartitionHealth.mockResolvedValue({
      checkedAt: 1_800_000_000_000,
      health: 'healthy',
      hasOpenAiCookies: true,
    });
    mockGetCodexAccount.mockResolvedValue(ACCOUNT);
    mockGetCodexLoginPartition.mockReturnValue(null);
    mockSetCodexLoginPartition.mockReturnValue(null);
    mockWaitForAuthFile.mockResolvedValue(AUTH_FILE);
    mockPersistNewCodexAccountFromAuthFile.mockResolvedValue(ACCOUNT);
    mockCreateCodexClient.mockReturnValue({
      startChatGptLogin: mockStartChatGptLogin,
      startChatGptDeviceCodeLogin: mockStartChatGptDeviceCodeLogin,
      waitForChatGptLoginCompletion: mockWaitForChatGptLoginCompletion,
      cancelChatGptLogin: mockCancelChatGptLogin,
      dispose: mockDispose,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('arms browser login completion before opening the embedded login window', async () => {
    const order: string[] = [];
    mockWaitForChatGptLoginCompletion.mockImplementation(() => {
      order.push('wait');
      return Promise.resolve();
    });
    mockOpenCodexLoginBrowserWindow.mockImplementation(() => {
      order.push('open');
      return {
        closed: new Promise(() => undefined),
        close: mockLoginWindowClose,
      };
    });

    const session = await CodexLoginSessionService.start();

    expect(order).toEqual(['wait', 'open']);
    expect(mockWaitForChatGptLoginCompletion).toHaveBeenCalledWith('browser-login');
    const openInput = mockOpenCodexLoginBrowserWindow.mock.calls[0]?.[0];
    expect(openInput?.partition).toMatch(/^persist:quotawing-login-/);
    expect(openInput?.url).toContain('https://auth.openai.com/oauth/authorize?');
    expect(new URL(openInput?.url ?? '').searchParams.get('quotawing_login_nonce')).toBeTruthy();
    expect(new URL(openInput?.url ?? '').searchParams.get('prompt')).toBeNull();
    expect(session.expiresAt).toBeNull();
    await CodexLoginSessionService.cancel(session.sessionId);
  });

  it('persists the account automatically when browser login completes', async () => {
    const order: string[] = [];
    mockFlushCodexLoginBrowserPartition.mockImplementation(async () => {
      order.push('flush');
    });
    mockProbeCodexLoginBrowserPartitionHealth.mockImplementation(async () => {
      order.push('probe');
      return {
        checkedAt: 1_800_000_000_000,
        health: 'healthy',
        hasOpenAiCookies: true,
      };
    });
    mockSetCodexLoginPartition.mockImplementation(() => {
      order.push('set-partition');
      return null;
    });

    const session = await CodexLoginSessionService.start();
    const result = await CodexLoginSessionService.complete(session.sessionId);

    expect(result).toEqual({ status: 'completed', accounts: [ACCOUNT] });
    expect(mockPersistNewCodexAccountFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({ authFile: AUTH_FILE }),
    );
    expect(mockSetCodexLoginPartition).toHaveBeenCalledWith({
      identityKey: 'account-1',
      partition: expect.stringMatching(/^persist:quotawing-login-/),
      source: 'login',
      health: 'healthy',
      lastUsedAt: 1_800_000_000_000,
      lastFlushAt: 1_800_000_000_000,
    });
    expect(mockFlushCodexLoginBrowserPartition).toHaveBeenCalledWith(
      expect.stringMatching(/^persist:quotawing-login-/),
    );
    expect(order).toEqual(['flush', 'probe', 'set-partition']);
    expect(mockLoginWindowClose).toHaveBeenCalled();
  });

  it('times out browser completion requests without cleaning up the live session', async () => {
    vi.useFakeTimers();
    let resolveCompletion!: () => void;
    mockWaitForChatGptLoginCompletion.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveCompletion = resolve;
      }),
    );

    const session = await CodexLoginSessionService.start();
    const timedOutCompletion = CodexLoginSessionService.complete(session.sessionId);
    timedOutCompletion.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(BROWSER_LOGIN_COMPLETE_TIMEOUT_MS);

    await expect(timedOutCompletion).rejects.toThrow('CODEX_LOGIN_TIMEOUT');
    expect(mockDispose).not.toHaveBeenCalled();
    expect(mockLoginWindowClose).not.toHaveBeenCalled();
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalled();

    resolveCompletion();

    await expect(CodexLoginSessionService.complete(session.sessionId)).resolves.toEqual({
      status: 'completed',
      accounts: [ACCOUNT],
    });
    expect(mockDispose).toHaveBeenCalledTimes(1);
    expect(mockLoginWindowClose).toHaveBeenCalledTimes(1);
  });

  it('uses a longer timeout for device-code completion requests', async () => {
    vi.useFakeTimers();
    mockWaitForChatGptLoginCompletion.mockReturnValue(new Promise(() => undefined));

    const session = await CodexLoginSessionService.startDeviceCode();
    const completion = CodexLoginSessionService.complete(session.sessionId);
    completion.catch(() => undefined);

    await vi.advanceTimersByTimeAsync(BROWSER_LOGIN_COMPLETE_TIMEOUT_MS);
    await Promise.resolve();
    expect(mockDispose).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(
      DEVICE_CODE_LOGIN_COMPLETE_TIMEOUT_MS - BROWSER_LOGIN_COMPLETE_TIMEOUT_MS,
    );

    await expect(completion).rejects.toThrow('CODEX_LOGIN_TIMEOUT');
    expect(mockDispose).not.toHaveBeenCalled();
    await CodexLoginSessionService.cancel(session.sessionId);
  });

  it('uses the existing account partition when repairing a Codex sign-in', async () => {
    mockGetCodexLoginPartition.mockReturnValue('persist:quotawing-existing-account');

    const session = await CodexLoginSessionService.start({ accountId: ACCOUNT.id });
    const result = await CodexLoginSessionService.complete(session.sessionId);

    expect(result).toEqual({ status: 'completed', accounts: [ACCOUNT] });
    expect(mockGetCodexAccount).toHaveBeenCalledWith(ACCOUNT.id);
    expect(mockOpenCodexLoginBrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        partition: 'persist:quotawing-existing-account',
      }),
    );
    const openedInput = mockOpenCodexLoginBrowserWindow.mock.calls.at(-1)?.[0];
    expect(openedInput).toBeDefined();
    const openedUrl = new URL(openedInput!.url);
    expect(openedUrl.searchParams.get('prompt')).toBeNull();
    expect(openedUrl.searchParams.get('max_age')).toBeNull();
    expect(openedUrl.searchParams.get('login_hint')).toBe(ACCOUNT.email);
    expect(mockPersistNewCodexAccountFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        authFile: AUTH_FILE,
        expectedAccount: ACCOUNT,
      }),
    );
    expect(mockSetCodexLoginPartition).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'repair',
      }),
    );
    expect(mockCreateCodexLoginPartitionName).not.toHaveBeenCalledWith(
      expect.stringMatching(/^repair-/),
    );
  });

  it('creates a stable repair partition when no existing account partition exists', async () => {
    await CodexLoginSessionService.start({ accountId: ACCOUNT.id });

    expect(mockCreateCodexLoginPartitionName).toHaveBeenCalledWith('repair-account-1');
    expect(mockOpenCodexLoginBrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        partition: 'persist:quotawing-repair-account-1-mockhash00000000',
      }),
    );
  });

  it('rejects repair completion when the returned auth belongs to another account', async () => {
    const mismatchedAuth = {
      ...AUTH_FILE,
      tokens: {
        ...AUTH_FILE.tokens,
        account_id: 'account-2',
      },
    };
    mockWaitForAuthFile.mockResolvedValueOnce(mismatchedAuth);
    mockPersistNewCodexAccountFromAuthFile.mockRejectedValueOnce(
      new Error('CODEX_RELOGIN_IDENTITY_MISMATCH'),
    );

    const session = await CodexLoginSessionService.start({ accountId: ACCOUNT.id });

    await expect(CodexLoginSessionService.complete(session.sessionId)).rejects.toThrow(
      'CODEX_RELOGIN_IDENTITY_MISMATCH',
    );
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith(
      'persist:quotawing-repair-account-1-mockhash00000000',
    );
    expect(mockPersistNewCodexAccountFromAuthFile).toHaveBeenCalledWith(
      expect.objectContaining({
        authFile: mismatchedAuth,
        expectedAccount: ACCOUNT,
      }),
    );
  });

  it('clears the previous partition when re-login updates the same account mapping', async () => {
    mockSetCodexLoginPartition.mockReturnValue('persist:quotawing-old');

    const session = await CodexLoginSessionService.start();
    await CodexLoginSessionService.complete(session.sessionId);

    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith('persist:quotawing-old');
  });

  it('cancels the login when the embedded login window is closed by the user', async () => {
    let closeWindow!: () => void;
    mockWaitForChatGptLoginCompletion.mockReturnValue(new Promise(() => undefined));
    mockOpenCodexLoginBrowserWindow.mockReturnValue({
      closed: new Promise<void>((resolve) => {
        closeWindow = resolve;
      }),
      close: mockLoginWindowClose,
    });

    const session = await CodexLoginSessionService.start();
    const completion = CodexLoginSessionService.complete(session.sessionId);

    closeWindow();

    await expect(completion).rejects.toThrow('CODEX_LOGIN_CANCELLED');
    expect(mockCancelChatGptLogin).toHaveBeenCalledWith('browser-login');
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith(
      expect.stringMatching(/^persist:quotawing-login-/),
    );
    expect(mockDispose).toHaveBeenCalled();
  });

  it('does not clear an existing account partition when repair login is cancelled', async () => {
    let closeWindow!: () => void;
    mockGetCodexLoginPartition.mockReturnValue('persist:quotawing-existing-account');
    mockWaitForChatGptLoginCompletion.mockReturnValue(new Promise(() => undefined));
    mockOpenCodexLoginBrowserWindow.mockReturnValue({
      closed: new Promise<void>((resolve) => {
        closeWindow = resolve;
      }),
      close: mockLoginWindowClose,
    });

    const session = await CodexLoginSessionService.start({ accountId: ACCOUNT.id });
    const completion = CodexLoginSessionService.complete(session.sessionId);

    closeWindow();

    await expect(completion).rejects.toThrow('CODEX_LOGIN_CANCELLED');
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalledWith(
      'persist:quotawing-existing-account',
    );
  });

  it('does not auto-fallback to device-code when browser completion fails', async () => {
    mockWaitForChatGptLoginCompletion.mockRejectedValueOnce(new Error('CODEX_LOGIN_FAILED'));

    const session = await CodexLoginSessionService.start();

    await expect(CodexLoginSessionService.complete(session.sessionId)).rejects.toThrow(
      'CODEX_LOGIN_FAILED',
    );
    expect(mockStartChatGptDeviceCodeLogin).not.toHaveBeenCalled();
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith(
      expect.stringMatching(/^persist:quotawing-login-/),
    );
  });

  it('can start a manual device-code login session without creating a browser partition', async () => {
    const session = await CodexLoginSessionService.startDeviceCode({ accountId: ACCOUNT.id });

    expect(session).toEqual(
      expect.objectContaining({
        mode: 'device-code',
        verificationUrl: 'https://openai.com/device',
        userCode: 'ABCD-EFGH',
        expiresAt: null,
      }),
    );
    expect(mockGetCodexAccount).toHaveBeenCalledWith(ACCOUNT.id);
    expect(mockGetCodexLoginPartition).not.toHaveBeenCalled();
    expect(mockCreateCodexLoginPartitionName).not.toHaveBeenCalled();
    expect(mockWaitForChatGptLoginCompletion).toHaveBeenCalledWith('device-login');
    await CodexLoginSessionService.cancel(session.sessionId);
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalled();
  });

  it('clears the transient browser partition when browser window open falls back to device-code', async () => {
    const order: string[] = [];
    mockOpenCodexLoginBrowserWindow.mockImplementation(() => {
      throw new Error('window unavailable');
    });
    mockCancelChatGptLogin.mockImplementation(async () => {
      order.push('cancel-browser');
    });
    mockClearCodexLoginBrowserPartition.mockImplementation(async () => {
      order.push('clear-partition');
    });
    mockStartChatGptDeviceCodeLogin.mockImplementation(async () => {
      order.push('start-device');
      return {
        loginId: 'device-login',
        verificationUrl: 'https://openai.com/device',
        userCode: 'ABCD-EFGH',
      };
    });

    const session = await CodexLoginSessionService.start();

    expect(session).toEqual(
      expect.objectContaining({
        mode: 'device-code',
        verificationUrl: 'https://openai.com/device',
        userCode: 'ABCD-EFGH',
      }),
    );
    expect(order).toEqual(['cancel-browser', 'clear-partition', 'start-device']);
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith(
      expect.stringMatching(/^persist:quotawing-login-/),
    );

    await CodexLoginSessionService.cancel(session.sessionId);
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledTimes(1);
  });

  it('does not clear an existing account partition when browser window fallback uses device-code', async () => {
    mockGetCodexLoginPartition.mockReturnValue('persist:quotawing-existing-account');
    mockOpenCodexLoginBrowserWindow.mockImplementation(() => {
      throw new Error('window unavailable');
    });

    const session = await CodexLoginSessionService.start({ accountId: ACCOUNT.id });

    expect(session.mode).toBe('device-code');
    expect(mockOpenCodexLoginBrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        partition: 'persist:quotawing-existing-account',
      }),
    );
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalledWith(
      'persist:quotawing-existing-account',
    );

    await CodexLoginSessionService.cancel(session.sessionId);
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalledWith(
      'persist:quotawing-existing-account',
    );
  });
  it('cancels a waiting completion and verifies disposal before removing its temporary home', async () => {
    vi.resetModules();
    const { CodexLoginSessionService: service } = await import('@/codex/codexLoginSessionService');
    const resume = Promise.withResolvers<void>();
    const disposing = Promise.withResolvers<void>();
    mockWaitForChatGptLoginCompletion.mockReturnValue(new Promise(() => undefined));
    mockDispose.mockImplementation(async () => {
      disposing.resolve();
      await resume.promise;
    });
    const session = await service.start();
    const home: unknown = mockCreateCodexClient.mock.calls[0]?.[1];
    if (typeof home !== 'string') throw new Error('fixture home missing');
    const complete = service.complete(session.sessionId);
    const cancelled = expect(complete).rejects.toThrow('CODEX_LOGIN_SERVICE_CLOSED');
    const shutdown = service.shutdown();
    await disposing.promise;
    expect(fs.existsSync(home)).toBe(true);
    expect(mockPersistNewCodexAccountFromAuthFile).not.toHaveBeenCalled();
    await expect(service.start()).rejects.toThrow('CODEX_LOGIN_SERVICE_CLOSED');
    resume.resolve();
    await Promise.all([cancelled, shutdown]);
    expect(fs.existsSync(home)).toBe(false);
    expect(mockDispose).toHaveBeenCalledWith({ requireExit: true });
  });

  it('lets admitted persistence finish before disposing instead of cancelling it halfway', async () => {
    vi.resetModules();
    const { CodexLoginSessionService: service } = await import('@/codex/codexLoginSessionService');
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    mockWaitForChatGptLoginCompletion.mockResolvedValue(undefined);
    mockDispose.mockResolvedValue(undefined);
    mockPersistNewCodexAccountFromAuthFile.mockImplementation(async () => {
      started.resolve();
      await resume.promise;
      return ACCOUNT;
    });
    const session = await service.start();
    const completion = service.complete(session.sessionId);
    await started.promise;
    let drained = false;
    const shutdown = service.shutdown().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    expect(mockDispose).not.toHaveBeenCalled();
    resume.resolve();
    await expect(completion).resolves.toMatchObject({ status: 'completed' });
    await shutdown;
    expect(drained).toBe(true);
    expect(mockDispose).toHaveBeenCalledOnce();
  });

  it('drains a delayed start without opening a window or falling back after shutdown', async () => {
    vi.resetModules();
    const { CodexLoginSessionService: service } = await import('@/codex/codexLoginSessionService');
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<typeof ACCOUNT>();
    mockDispose.mockResolvedValue(undefined);
    mockGetCodexAccount.mockImplementation(() => {
      started.resolve();
      return resume.promise;
    });
    const start = service.start({ accountId: ACCOUNT.id });
    const rejected = expect(start).rejects.toThrow('CODEX_LOGIN_SERVICE_CLOSED');
    await started.promise;
    const shutdown = service.shutdown();
    resume.resolve(ACCOUNT);
    await Promise.all([shutdown, rejected]);
    expect(mockOpenCodexLoginBrowserWindow).not.toHaveBeenCalled();
    expect(mockStartChatGptDeviceCodeLogin).not.toHaveBeenCalled();
    const home: unknown = mockCreateCodexClient.mock.calls[0]?.[1];
    if (typeof home !== 'string') throw new Error('fixture home missing');
    expect(fs.existsSync(home)).toBe(false);
  });
});

describe('sweepStaleCodexLoginTempDirectories', () => {
  const createdDirs: string[] = [];

  function makeTempDir(prefix: string, ageMs: number): string {
    const dirPath = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    createdDirs.push(dirPath);
    const pastTime = (Date.now() - ageMs) / 1000;
    fs.utimesSync(dirPath, pastTime, pastTime);
    return dirPath;
  }

  afterEach(() => {
    while (createdDirs.length > 0) {
      const dirPath = createdDirs.pop();
      if (dirPath) {
        fs.rmSync(dirPath, { recursive: true, force: true });
      }
    }
  });

  it('removes only stale Codex login temp directories, leaving fresh and unrelated ones alone', async () => {
    const staleLoginDir = makeTempDir(LOGIN_TEMP_DIR_PREFIX, 2 * 60 * 60 * 1000);
    const freshLoginDir = makeTempDir(LOGIN_TEMP_DIR_PREFIX, 60 * 1000);
    const unrelatedDir = makeTempDir('quotawing-some-other-temp-', 2 * 60 * 60 * 1000);

    await sweepStaleCodexLoginTempDirectories();

    expect(fs.existsSync(staleLoginDir)).toBe(false);
    expect(fs.existsSync(freshLoginDir)).toBe(true);
    expect(fs.existsSync(unrelatedDir)).toBe(true);
  });
});
