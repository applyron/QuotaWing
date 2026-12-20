import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetLocalCodexSetting, mockSetLocalCodexSetting } = vi.hoisted(() => ({
  mockGetLocalCodexSetting: vi.fn(),
  mockSetLocalCodexSetting: vi.fn(),
}));

vi.mock('../../codex/codexAdapter/localSettings', () => ({
  getLocalCodexSetting: mockGetLocalCodexSetting,
  setLocalCodexSetting: mockSetLocalCodexSetting,
}));

import { CACHE_KEY } from '../../codex/codexAdapter/constants';
import { readCachedStatus, writeCachedStatus } from '../../codex/codexAdapter/status';
import type { CodexCurrentStatus } from '../../codex/types';

function buildStatus(overrides: Partial<CodexCurrentStatus> = {}): CodexCurrentStatus {
  return {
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
    session: {
      state: 'ready',
      accountType: 'chatgpt',
      authMode: 'chatgpt',
      email: 'codex@example.com',
      planType: 'team',
      requiresOpenaiAuth: true,
      serviceTier: 'team',
      agentMode: 'agent',
      lastUpdatedAt: 1,
    },
    liveAccountIdentityKey: 'acc-1',
    quota: null,
    quotaByLimitId: null,
    isProcessRunning: false,
    lastUpdatedAt: 1,
    fromCache: false,
    activeRuntimeId: 'global-local',
    requiresRuntimeSelection: false,
    hasRuntimeMismatch: false,
    pendingRuntimeApply: null,
    runtimes: [],
    ...overrides,
  };
}

describe('Codex status cache local-only davranışı', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('status cache local setting üzerinden okunur', () => {
    const cachedStatus = buildStatus({ fromCache: false });
    mockGetLocalCodexSetting.mockReturnValue(cachedStatus);

    const status = readCachedStatus();

    expect(status).toEqual({ ...cachedStatus, fromCache: true });
    expect(mockGetLocalCodexSetting).toHaveBeenCalledWith(CACHE_KEY, null);
  });

  it('status cache local setting içine yazılır', () => {
    const status = buildStatus({ fromCache: true });

    writeCachedStatus(status);

    expect(mockSetLocalCodexSetting).toHaveBeenCalledWith(CACHE_KEY, {
      ...status,
      fromCache: false,
    });
  });

  it('bozuk status cache değerini güvenli biçimde yok sayar', () => {
    mockGetLocalCodexSetting.mockReturnValue({ session: null });

    expect(readCachedStatus()).toBeNull();
  });
});
