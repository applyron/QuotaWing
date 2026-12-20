import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockCollectRateLimitsOnly,
  mockCreateCodexClient,
  mockGetActiveAccount,
  mockReadCodexAuthFile,
  mockUpdateQuotaSnapshot,
  mockUpdateSnapshot,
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
    mockCollectRateLimitsOnly: vi.fn(),
    mockCreateCodexClient: vi.fn(),
    mockGetActiveAccount: vi.fn(),
    mockReadCodexAuthFile: vi.fn(),
    mockUpdateQuotaSnapshot: vi.fn(),
    mockUpdateSnapshot: vi.fn(),
    runtime,
  };
});

vi.mock('../../codex/codexAccountStore', () => ({
  CodexAccountStore: {
    getActiveAccount: mockGetActiveAccount,
    updateQuotaSnapshot: mockUpdateQuotaSnapshot,
    updateSnapshot: mockUpdateSnapshot,
  },
}));

vi.mock('../../codex/codexAuth', () => ({
  getCodexEmailHint: vi.fn(() => null),
  getCodexWorkspaceFromAuthFile: vi.fn(() => null),
  readCodexAuthFile: mockReadCodexAuthFile,
}));

vi.mock('../../codex/codexAdapter/status', () => ({
  createCodexClient: mockCreateCodexClient,
  normalizeCodexAuthMode: vi.fn((value: string | null | undefined) =>
    value === 'chatgpt' || value === 'apikey' || value === 'chatgptAuthTokens' ? value : null,
  ),
}));

import {
  resetActiveQuotaOnlySyncStateForTests,
  setSharedQuotaReader,
  syncActiveCodexAccountQuotaOnly,
} from '../../codex/codexAdapter/activeQuotaSync';
import type { CodexAccountRecord, CodexAuthFile } from '../../codex/types';

const authFile: CodexAuthFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  tokens: {
    account_id: 'acc-active',
    access_token: 'access',
    refresh_token: 'refresh',
    id_token: 'id',
  },
  last_refresh: null,
};

const activeAccount: CodexAccountRecord = {
  id: 'record-active',
  email: 'active@example.com',
  label: null,
  accountId: 'acc-active',
  authMode: 'chatgpt',
  workspace: null,
  isActive: true,
  sortOrder: 1,
  createdAt: 1,
  updatedAt: 2,
  lastRefreshedAt: 3,
  snapshot: {
    session: {
      state: 'ready',
      accountType: 'chatgpt',
      authMode: 'chatgpt',
      email: 'active@example.com',
      planType: 'plus',
      requiresOpenaiAuth: false,
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt: 100,
    },
    quota: null,
    quotaByLimitId: null,
    lastUpdatedAt: 100,
  },
};

describe('active Codex quota-only sync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-31T15:00:00.000Z'));
    vi.clearAllMocks();
    resetActiveQuotaOnlySyncStateForTests();
    mockReadCodexAuthFile.mockReturnValue(authFile);
    mockGetActiveAccount.mockResolvedValue(activeAccount);
    mockUpdateQuotaSnapshot.mockImplementation(async (input) => ({
      ...activeAccount,
      snapshot: activeAccount.snapshot
        ? {
            ...activeAccount.snapshot,
            quota: input.quota,
            quotaByLimitId: input.quotaByLimitId,
            lastUpdatedAt: input.lastUpdatedAt,
          }
        : null,
    }));
    mockUpdateSnapshot.mockResolvedValue(undefined);
    mockCollectRateLimitsOnly.mockResolvedValue({
      rateLimits: {
        rateLimitResetCredits: { availableCount: 2, credits: [] },
        rateLimits: {
          planType: 'plus',
          primary: {
            usedPercent: 23,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: null,
          credits: null,
        },
        rateLimitsByLimitId: {
          primary: {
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
      },
      latestRateLimitsNotification: null,
      authError: null,
    });
    mockCreateCodexClient.mockReturnValue({
      collectRateLimitsOnly: mockCollectRateLimitsOnly,
    });
  });

  afterEach(() => {
    setSharedQuotaReader(undefined);
    vi.useRealTimers();
  });

  it('reuses a matching desktop measurement without starting a second client', async () => {
    setSharedQuotaReader(async (account) => account.id === activeAccount.id);
    const fresh = {
      ...activeAccount,
      snapshot: {
        ...activeAccount.snapshot!,
        quota: { primary: { usedPercent: 95 } },
        lastUpdatedAt: Date.now(),
      },
    };
    mockGetActiveAccount.mockResolvedValue(fresh);
    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });
    expect(result.account).toEqual(fresh);
    expect(mockCreateCodexClient).not.toHaveBeenCalled();
  });
  it('retries quota-only probes with increasing pauses after failures', async () => {
    mockCollectRateLimitsOnly.mockRejectedValue(new Error('offline'));
    const probe = () =>
      syncActiveCodexAccountQuotaOnly({ runtime, account: activeAccount, authFile });
    await probe();
    for (const delay of [20000, 40000, 80000, 160000, 300000, 300000]) {
      vi.advanceTimersByTime(delay - 1);
      expect((await probe()).didAttempt).toBe(false);
      vi.advanceTimersByTime(1);
      expect((await probe()).didAttempt).toBe(true);
    }
  });
  it('updates only the active account quota snapshot from global CODEX_HOME', async () => {
    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });

    expect(mockCreateCodexClient).toHaveBeenCalledWith(runtime, runtime.storagePath);
    expect(mockCollectRateLimitsOnly).toHaveBeenCalledWith({
      timeoutMs: 5000,
      notificationWaitMs: 150,
    });
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
    expect(mockUpdateQuotaSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        id: activeAccount.id,
        expectedIdentityKey: activeAccount.accountId,
        quota: expect.objectContaining({
          availableResets: 2,
          planType: 'plus',
          primary: expect.objectContaining({ usedPercent: 23 }),
        }),
        quotaByLimitId: expect.objectContaining({
          primary: expect.objectContaining({
            primary: expect.objectContaining({ usedPercent: 23 }),
          }),
        }),
        lastUpdatedAt: Date.parse('2026-05-31T15:00:00.000Z'),
      }),
    );
    expect(result.didUpdate).toBe(true);
    expect(result.account?.snapshot?.session).toEqual(activeAccount.snapshot!.session);
    expect(result.account?.lastRefreshedAt).toBe(activeAccount.lastRefreshedAt);
  });

  it('merges delayed quota-only results without carrying stale session metadata', async () => {
    const newerStoredAccount = {
      ...activeAccount,
      lastRefreshedAt: 9_999,
      snapshot: {
        ...activeAccount.snapshot!,
        session: {
          ...activeAccount.snapshot!.session,
          email: 'newer@example.com',
          planType: 'team',
          lastUpdatedAt: 9_000,
        },
        lastUpdatedAt: 9_000,
      },
    };
    mockUpdateQuotaSnapshot.mockImplementationOnce(async (input) => ({
      ...newerStoredAccount,
      snapshot: {
        ...newerStoredAccount.snapshot,
        quota: input.quota,
        quotaByLimitId: input.quotaByLimitId,
        lastUpdatedAt: input.lastUpdatedAt,
      },
    }));

    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });

    expect(mockUpdateQuotaSnapshot).toHaveBeenCalledWith(
      expect.not.objectContaining({
        session: expect.anything(),
      }),
    );
    expect(result.didUpdate).toBe(true);
    expect(result.account?.snapshot?.session).toEqual(newerStoredAccount.snapshot.session);
    expect(result.account?.lastRefreshedAt).toBe(newerStoredAccount.lastRefreshedAt);
  });

  it('skips sync when global auth belongs to another account', async () => {
    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile: {
        ...authFile,
        tokens: {
          ...authFile.tokens!,
          account_id: 'acc-other',
        },
      },
    });

    expect(result.didAttempt).toBe(false);
    expect(mockCreateCodexClient).not.toHaveBeenCalled();
    expect(mockUpdateQuotaSnapshot).not.toHaveBeenCalled();
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
  });

  it('marks the active account as requiring login when quota-only sync sees a terminal auth error', async () => {
    mockCollectRateLimitsOnly.mockResolvedValue({
      rateLimits: null,
      latestRateLimitsNotification: null,
      authError: 'token_revoked',
    });

    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });

    expect(result.didAttempt).toBe(true);
    expect(result.didUpdate).toBe(true);
    expect(mockUpdateQuotaSnapshot).not.toHaveBeenCalled();
    expect(mockUpdateSnapshot).toHaveBeenCalledWith(
      activeAccount.id,
      expect.objectContaining({
        session: expect.objectContaining({
          state: 'requires_login',
          requiresOpenaiAuth: true,
        }),
        quota: activeAccount.snapshot?.quota,
        quotaByLimitId: activeAccount.snapshot?.quotaByLimitId,
      }),
    );
    expect(result.account?.snapshot?.session.state).toBe('requires_login');
  });

  it('preserves the previous snapshot when quota read fails without a terminal auth error', async () => {
    mockCollectRateLimitsOnly.mockResolvedValue({
      rateLimits: null,
      latestRateLimitsNotification: null,
      authError: 'temporary upstream failure',
    });

    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });

    expect(result.didAttempt).toBe(true);
    expect(result.didUpdate).toBe(false);
    expect(mockUpdateQuotaSnapshot).not.toHaveBeenCalled();
    expect(mockUpdateSnapshot).not.toHaveBeenCalled();
  });

  it('keeps the previous account when quota-only store merge is rejected as a no-op', async () => {
    mockUpdateQuotaSnapshot.mockResolvedValueOnce(null);

    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });

    expect(mockUpdateQuotaSnapshot).toHaveBeenCalled();
    expect(result.didAttempt).toBe(true);
    expect(result.didUpdate).toBe(false);
    expect(result.account).toBe(activeAccount);
  });

  it('throttles repeated active quota-only probes for the same identity', async () => {
    await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });
    await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: activeAccount,
      authFile,
    });

    expect(mockCollectRateLimitsOnly).toHaveBeenCalledTimes(1);
  });

  it('does not refresh accounts already marked as requiring login', async () => {
    const result = await syncActiveCodexAccountQuotaOnly({
      runtime,
      account: {
        ...activeAccount,
        snapshot: {
          ...activeAccount.snapshot!,
          session: {
            ...activeAccount.snapshot!.session,
            state: 'requires_login',
          },
        },
      },
      authFile,
    });

    expect(result.didAttempt).toBe(false);
    expect(mockCreateCodexClient).not.toHaveBeenCalled();
    expect(mockUpdateQuotaSnapshot).not.toHaveBeenCalled();
  });
});
