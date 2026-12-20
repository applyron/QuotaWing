import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockCancelChatGptLogin,
  mockClearCodexLoginBrowserPartition,
  mockCollectSnapshot,
  mockCreateCodexClient,
  mockDispose,
  mockGetCodexLoginPartition,
  mockMarkCodexLoginPartitionHealth,
  mockMarkCodexLoginPartitionRecovered,
  mockOpenCodexLoginBrowserWindow,
  mockStartChatGptLogin,
  mockWaitForAuthFile,
  mockWaitForChatGptLoginCompletion,
  runtime,
} = vi.hoisted(() => ({
  mockCancelChatGptLogin: vi.fn(),
  mockClearCodexLoginBrowserPartition: vi.fn(),
  mockCollectSnapshot: vi.fn(),
  mockCreateCodexClient: vi.fn(),
  mockDispose: vi.fn(),
  mockGetCodexLoginPartition: vi.fn(),
  mockMarkCodexLoginPartitionHealth: vi.fn(),
  mockMarkCodexLoginPartitionRecovered: vi.fn(),
  mockOpenCodexLoginBrowserWindow: vi.fn(),
  mockStartChatGptLogin: vi.fn(),
  mockWaitForAuthFile: vi.fn(),
  mockWaitForChatGptLoginCompletion: vi.fn(),
  runtime: {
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
  },
}));

vi.mock('@/codex/codexLoginPartitionStore', () => ({
  getCodexLoginPartition: mockGetCodexLoginPartition,
  markCodexLoginPartitionHealth: mockMarkCodexLoginPartitionHealth,
  markCodexLoginPartitionRecovered: mockMarkCodexLoginPartitionRecovered,
}));

vi.mock('@/codex/codexLoginBrowserWindowService', () => ({
  clearCodexLoginBrowserPartition: mockClearCodexLoginBrowserPartition,
  openCodexLoginBrowserWindow: mockOpenCodexLoginBrowserWindow,
}));

vi.mock('@/codex/codexAdapter/status', () => ({
  createCodexClient: mockCreateCodexClient,
  waitForAuthFile: mockWaitForAuthFile,
  withTemporaryCodexHome: vi.fn(
    (
      _runtime,
      _prefix: string,
      action: (home: { hostPath: string; runtimePath: string }) => unknown,
    ) => action({ hostPath: '/tmp/quotawing-codex', runtimePath: '/tmp/quotawing-codex' }),
  ),
}));

import { tryRecoverCodexAuthFromLoginPartition } from '@/codex/codexPartitionRecovery';
import type { CodexAccountRecord, CodexAuthFile, CodexWorkspaceSummary } from '@/codex/types';

const ACCOUNT: CodexAccountRecord = {
  id: 'record-1',
  email: 'codex@example.com',
  label: null,
  accountId: 'account-1',
  authMode: 'chatgpt',
  workspace: null,
  isActive: true,
  sortOrder: 0,
  createdAt: 1,
  updatedAt: 2,
  lastRefreshedAt: 3,
  snapshot: null,
};

const AUTH_FILE: CodexAuthFile = {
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

const BROWSER_AUTH_URL =
  'https://auth.openai.com/oauth/authorize?client_id=codex&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback';

function encodeJwtPayload(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `header.${encoded}.signature`;
}

function createWorkspaceAuthFile(workspace: CodexWorkspaceSummary | null): CodexAuthFile {
  return {
    ...AUTH_FILE,
    tokens: {
      ...AUTH_FILE.tokens!,
      id_token: encodeJwtPayload({
        email: 'codex@example.com',
        'https://api.openai.com/auth': workspace
          ? {
              active_organization_id: workspace.id,
              chatgpt_plan_type: 'team',
              organizations: [
                {
                  id: workspace.id,
                  title: workspace.title,
                  is_default: true,
                },
              ],
            }
          : {
              chatgpt_plan_type: 'team',
              organizations: [],
            },
      }),
    },
  };
}

function createSnapshot(planType: string | null = 'plus') {
  return {
    account: {
      account: {
        type: 'chatgpt',
        email: 'codex@example.com',
        planType,
      },
      requiresOpenaiAuth: false,
    },
    rateLimits: null,
    authStatus: null,
    config: null,
    authMode: 'chatgpt',
    planTypeHint: planType,
    latestRateLimitsNotification: null,
    authError: null,
  };
}

const TEAM_WORKSPACE: CodexWorkspaceSummary = {
  id: 'workspace-team',
  title: 'Team Workspace',
  role: null,
  isDefault: false,
};

const OTHER_WORKSPACE: CodexWorkspaceSummary = {
  id: 'workspace-other',
  title: 'Other Workspace',
  role: null,
  isDefault: false,
};

describe('Codex partition recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCodexLoginPartition.mockReturnValue('persist:quotawing-account-1');
    mockMarkCodexLoginPartitionHealth.mockReturnValue({
      partition: 'persist:quotawing-account-1',
    });
    mockMarkCodexLoginPartitionRecovered.mockReturnValue({
      partition: 'persist:quotawing-account-1',
    });
    mockStartChatGptLogin.mockResolvedValue({
      loginId: 'login-1',
      authUrl: BROWSER_AUTH_URL,
    });
    mockCollectSnapshot.mockResolvedValue(createSnapshot());
    mockWaitForChatGptLoginCompletion.mockResolvedValue(undefined);
    mockCancelChatGptLogin.mockResolvedValue(undefined);
    mockClearCodexLoginBrowserPartition.mockResolvedValue(undefined);
    mockDispose.mockResolvedValue(undefined);
    mockWaitForAuthFile.mockResolvedValue(AUTH_FILE);
    mockOpenCodexLoginBrowserWindow.mockReturnValue({
      closed: new Promise(() => undefined),
      close: vi.fn(),
    });
    mockCreateCodexClient.mockReturnValue({
      startChatGptLogin: mockStartChatGptLogin,
      waitForChatGptLoginCompletion: mockWaitForChatGptLoginCompletion,
      cancelChatGptLogin: mockCancelChatGptLogin,
      collectSnapshot: mockCollectSnapshot,
      dispose: mockDispose,
    });
  });

  it('uses the stored partition to recover a fresh auth file', async () => {
    const authFile = await tryRecoverCodexAuthFromLoginPartition({
      account: ACCOUNT,
      runtime,
    });

    expect(authFile).toBe(AUTH_FILE);
    expect(mockOpenCodexLoginBrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        partition: 'persist:quotawing-account-1',
        show: false,
      }),
    );
    const openedInput = mockOpenCodexLoginBrowserWindow.mock.calls.at(-1)?.[0];
    expect(openedInput).toBeDefined();
    expect(new URL(openedInput!.url).searchParams.get('login_hint')).toBe(ACCOUNT.email);
    expect(mockCollectSnapshot).toHaveBeenCalledWith({
      refreshToken: false,
      timeoutMs: 5000,
    });
    expect(mockCancelChatGptLogin).not.toHaveBeenCalled();
    expect(mockMarkCodexLoginPartitionRecovered).toHaveBeenCalledWith({
      identityKey: 'account-1',
      partition: 'persist:quotawing-account-1',
    });
  });

  it('accepts recovered auth when account and team workspace identity match', async () => {
    const teamAccount = {
      ...ACCOUNT,
      workspace: TEAM_WORKSPACE,
    };
    const authFile = createWorkspaceAuthFile(TEAM_WORKSPACE);
    mockWaitForAuthFile.mockResolvedValue(authFile);
    mockCollectSnapshot.mockResolvedValue(createSnapshot('team'));

    await expect(
      tryRecoverCodexAuthFromLoginPartition({
        account: teamAccount,
        runtime,
      }),
    ).resolves.toBe(authFile);

    expect(mockGetCodexLoginPartition).toHaveBeenCalledWith('account-1::workspace-team');
    expect(mockMarkCodexLoginPartitionHealth).not.toHaveBeenCalled();
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalled();
  });

  it('rejects and clears the partition when recovered team workspace differs', async () => {
    const teamAccount = {
      ...ACCOUNT,
      workspace: TEAM_WORKSPACE,
    };
    mockWaitForAuthFile.mockResolvedValue(createWorkspaceAuthFile(OTHER_WORKSPACE));
    mockCollectSnapshot.mockResolvedValue(createSnapshot('team'));

    await expect(
      tryRecoverCodexAuthFromLoginPartition({
        account: teamAccount,
        runtime,
      }),
    ).resolves.toBeNull();

    expect(mockMarkCodexLoginPartitionHealth).toHaveBeenCalledWith({
      identityKey: 'account-1::workspace-team',
      partition: 'persist:quotawing-account-1',
      source: 'recovered',
      health: 'mismatched',
      lastUsedAt: expect.any(Number),
    });
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith('persist:quotawing-account-1');
  });

  it('rejects and clears the partition when a personal account recovers a team workspace', async () => {
    mockWaitForAuthFile.mockResolvedValue(createWorkspaceAuthFile(TEAM_WORKSPACE));
    mockCollectSnapshot.mockResolvedValue(createSnapshot('team'));

    await expect(
      tryRecoverCodexAuthFromLoginPartition({
        account: ACCOUNT,
        runtime,
      }),
    ).resolves.toBeNull();

    expect(mockMarkCodexLoginPartitionHealth).toHaveBeenCalledWith({
      identityKey: 'account-1',
      partition: 'persist:quotawing-account-1',
      source: 'recovered',
      health: 'mismatched',
      lastUsedAt: expect.any(Number),
    });
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith('persist:quotawing-account-1');
  });

  it('rejects without clearing when a team account recovery cannot resolve workspace metadata', async () => {
    mockWaitForAuthFile.mockResolvedValue(createWorkspaceAuthFile(null));
    mockCollectSnapshot.mockResolvedValue(createSnapshot('team'));

    await expect(
      tryRecoverCodexAuthFromLoginPartition({
        account: {
          ...ACCOUNT,
          workspace: TEAM_WORKSPACE,
        },
        runtime,
      }),
    ).resolves.toBeNull();

    expect(mockMarkCodexLoginPartitionHealth).not.toHaveBeenCalled();
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalled();
  });

  it('skips recovery when no partition is mapped for the account identity', async () => {
    mockGetCodexLoginPartition.mockReturnValue(null);

    await expect(
      tryRecoverCodexAuthFromLoginPartition({
        account: ACCOUNT,
        runtime,
      }),
    ).resolves.toBeNull();
    expect(mockCreateCodexClient).not.toHaveBeenCalled();
  });

  it('rejects auth files that belong to a different Codex account', async () => {
    mockWaitForAuthFile.mockResolvedValue({
      ...AUTH_FILE,
      tokens: {
        ...AUTH_FILE.tokens!,
        account_id: 'other-account',
      },
    });

    await expect(
      tryRecoverCodexAuthFromLoginPartition({
        account: ACCOUNT,
        runtime,
      }),
    ).resolves.toBeNull();
    expect(mockCollectSnapshot).not.toHaveBeenCalled();
    expect(mockMarkCodexLoginPartitionHealth).toHaveBeenCalledWith({
      identityKey: 'account-1',
      partition: 'persist:quotawing-account-1',
      source: 'recovered',
      health: 'mismatched',
      lastUsedAt: expect.any(Number),
    });
    expect(mockClearCodexLoginBrowserPartition).toHaveBeenCalledWith('persist:quotawing-account-1');
  });

  it('returns null when app-server snapshot cannot be read after login completion', async () => {
    mockCollectSnapshot.mockRejectedValue(new Error('snapshot failed'));

    await expect(
      tryRecoverCodexAuthFromLoginPartition({
        account: ACCOUNT,
        runtime,
      }),
    ).resolves.toBeNull();

    expect(mockWaitForAuthFile).toHaveBeenCalled();
    expect(mockDispose).toHaveBeenCalled();
    expect(mockMarkCodexLoginPartitionHealth).not.toHaveBeenCalled();
    expect(mockClearCodexLoginBrowserPartition).not.toHaveBeenCalled();
  });
});
