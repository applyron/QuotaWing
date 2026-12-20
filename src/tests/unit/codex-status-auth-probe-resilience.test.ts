import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CodexRuntimeEnvironment } from '../../codex/codexAdapter/types';
import type { CodexAppServerSnapshot } from '../../codex/codexAppServerClient';
import type { CodexAuthFile } from '../../codex/types';

const { mockCollectSnapshot } = vi.hoisted(() => ({
  mockCollectSnapshot: vi.fn(),
}));

vi.mock('../../codex/codexAppServerClient', () => ({
  CodexAppServerClient: class {
    collectSnapshot = mockCollectSnapshot;
  },
}));

vi.mock('../../codex/codexAuth', () => ({
  getCodexAuthFilePath: (codexHome: string) => `${codexHome}/auth.json`,
  getCodexEmailHint: () => null,
  getCodexPlanTypeHint: () => null,
  getCodexWorkspaceFromAuthFile: () => null,
  readCodexAuthFile: vi.fn(() => null),
  writeCodexAuthFile: vi.fn(),
}));

import { probeRuntimeStatusFromAuthFile } from '../../codex/codexAdapter/status';

const runtime: CodexRuntimeEnvironment = {
  id: 'global-local',
  displayName: 'Global Codex CLI',
  installation: {
    platformSupported: true,
    available: true,
    reason: 'ready',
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

const authFile: CodexAuthFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  tokens: {
    id_token: 'id-token',
    access_token: 'access-token',
    refresh_token: 'refresh-token',
    account_id: 'acct-1',
  },
  last_refresh: new Date().toISOString(),
};

function buildSnapshot(overrides: Partial<CodexAppServerSnapshot>): CodexAppServerSnapshot {
  return {
    account: null,
    rateLimits: null,
    authStatus: null,
    config: null,
    authMode: null,
    planTypeHint: null,
    latestRateLimitsNotification: null,
    authError: null,
    ...overrides,
  };
}

async function probe() {
  return probeRuntimeStatusFromAuthFile({
    runtime,
    authFile,
    getPreferredCodexEmail: (_file, fallbackEmail) => fallbackEmail ?? null,
    codexHomePath: '/tmp/codex-home',
  });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('probeRuntimeStatusFromAuthFile session-state resilience', () => {
  it('marks the session ready when account/read succeeds', async () => {
    mockCollectSnapshot.mockResolvedValue(
      buildSnapshot({
        account: {
          account: { type: 'chatgpt', email: 'a@b.com', planType: 'plus' },
          requiresOpenaiAuth: true,
        },
      }),
    );

    const result = await probe();

    expect(result.status.session.state).toBe('ready');
  });

  it('rejects an account/read email inconsistent with the authenticated file', async () => {
    mockCollectSnapshot.mockResolvedValue(
      buildSnapshot({
        account: {
          account: { type: 'chatgpt', email: 'other@example.invalid', planType: 'plus' },
          requiresOpenaiAuth: true,
        },
      }),
    );
    const result = await probeRuntimeStatusFromAuthFile({
      runtime,
      authFile,
      getPreferredCodexEmail: () => 'first@example.invalid',
      codexHomePath: '/tmp/codex-home',
    });
    expect(result.status.session.state).toBe('unavailable');
    expect(result.status.liveAccountIdentityKey).toBeNull();
    expect(result.authError).toBe('CODEX_AUTH_IDENTITY_MISMATCH');
  });

  it('does not demand a relogin when the probe itself fails transiently', async () => {
    mockCollectSnapshot.mockResolvedValue(
      buildSnapshot({ authError: 'Request timed out after 8000ms' }),
    );

    const result = await probe();

    expect(result.status.session.state).toBe('unavailable');
  });

  it('requires relogin only when account/read fulfills and confirms no account', async () => {
    mockCollectSnapshot.mockResolvedValue(buildSnapshot({ account: null, authError: null }));

    const result = await probe();

    expect(result.status.session.state).toBe('requires_login');
  });

  it('requires relogin when the backend reports a genuinely terminal auth error', async () => {
    mockCollectSnapshot.mockResolvedValue(
      buildSnapshot({ authError: 'token_revoked: refresh token has been revoked' }),
    );

    const result = await probe();

    expect(result.status.session.state).toBe('requires_login');
  });
});
