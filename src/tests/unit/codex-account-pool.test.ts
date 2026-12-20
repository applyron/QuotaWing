import { describe, expect, it, vi } from 'vitest';

vi.mock('../../codex/codexPartitionRecovery', () => ({
  tryRecoverCodexAuthFromLoginPartition: vi.fn(),
}));

import {
  createNonDestructiveStoredSnapshot,
  createStoredSnapshotFromAuthFile,
  getBackgroundCodexRefreshDecision,
  shouldQuarantineAccountForRelogin,
} from '../../codex/codexAdapter/accountPool';
import type { CodexAccountRecord, CodexAuthFile, CodexCurrentStatus } from '../../codex/types';

const now = 1_779_999_000_000;

const authFile: CodexAuthFile = {
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  tokens: {
    account_id: 'acct-codex',
    access_token: 'access',
    refresh_token: 'refresh',
    id_token: 'id',
  },
  last_refresh: '2026-05-31T12:00:00.000Z',
};

function createReadyAccount(): CodexAccountRecord {
  return {
    id: 'record-1',
    email: 'codex@example.com',
    label: null,
    accountId: 'acct-codex',
    authMode: 'chatgpt',
    workspace: null,
    isActive: false,
    sortOrder: 1,
    createdAt: now - 5000,
    updatedAt: now - 4000,
    lastRefreshedAt: now - 3000,
    snapshot: {
      session: {
        state: 'ready',
        accountType: 'chatgpt',
        authMode: 'chatgpt',
        email: 'codex@example.com',
        planType: 'plus',
        requiresOpenaiAuth: false,
        serviceTier: null,
        agentMode: null,
        lastUpdatedAt: now - 3000,
      },
      quota: {
        limitId: 'codex',
        limitName: null,
        planType: 'plus',
        primary: {
          usedPercent: 10,
          resetsAt: null,
          windowDurationMins: 300,
        },
        secondary: {
          usedPercent: 20,
          resetsAt: null,
          windowDurationMins: 10080,
        },
        credits: null,
      },
      quotaByLimitId: null,
      lastUpdatedAt: now - 3000,
    },
  };
}

function createStatus(state: CodexCurrentStatus['session']['state']): CodexCurrentStatus {
  return {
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
    session: {
      state,
      accountType: null,
      authMode: null,
      email: null,
      planType: null,
      requiresOpenaiAuth: state !== 'ready',
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt: now,
    },
    liveAccountIdentityKey: null,
    quota: null,
    quotaByLimitId: null,
    isProcessRunning: false,
    lastUpdatedAt: now,
    fromCache: false,
    activeRuntimeId: 'global-local',
    requiresRuntimeSelection: false,
    hasRuntimeMismatch: false,
    pendingRuntimeApply: null,
    runtimes: [],
  };
}

describe('Codex account pool snapshot safety', () => {
  it('marks failed auth probes as requiring sign-in without presenting stale quota as live', () => {
    const account = createReadyAccount();
    const snapshot = createNonDestructiveStoredSnapshot(account, createStatus('requires_login'));

    expect(snapshot.session.state).toBe('requires_login');
    expect(snapshot.session.email).toBe('codex@example.com');
    expect(snapshot.session.planType).toBe('plus');
    expect(snapshot.quota).toEqual({ ...account.snapshot?.quota, stale: true });
    expect(snapshot.lastUpdatedAt).toBe(now);
  });

  it('does not turn an explicitly failed auth probe into a healthy stored snapshot', () => {
    const snapshot = createStoredSnapshotFromAuthFile(authFile, createStatus('requires_login'));

    expect(snapshot.session.state).toBe('requires_login');
    expect(snapshot.session.email).toBeNull();
    expect(snapshot.quota).toBeNull();
  });

  it('quarantines common Codex token failures for re-login instead of hiding them', () => {
    expect(shouldQuarantineAccountForRelogin(new Error('token_revoked'))).toBe(true);
    expect(shouldQuarantineAccountForRelogin(new Error('401 Unauthorized'))).toBe(true);
    expect(shouldQuarantineAccountForRelogin(new Error('network timeout'))).toBe(false);
  });

  it('queries quota even when the inactive session is fresh', () => {
    const inactive = createReadyAccount();

    expect(
      getBackgroundCodexRefreshDecision({
        account: inactive,
        authFile,
        now: Date.parse('2026-05-31T13:00:00.000Z'),
      }),
    ).toEqual(
      expect.objectContaining({
        shouldRefresh: true,
        reason: 'quota_probe',
        forceTokenRefresh: false,
      }),
    );
  });

  it('refreshes stale inactive ready accounts during background refresh', () => {
    const inactive = createReadyAccount();
    const staleAuthFile = {
      ...authFile,
      last_refresh: '2026-05-30T23:00:00.000Z',
    };

    expect(
      getBackgroundCodexRefreshDecision({
        account: inactive,
        authFile: staleAuthFile,
        now: Date.parse('2026-05-31T12:00:00.000Z'),
      }),
    ).toEqual(
      expect.objectContaining({
        shouldRefresh: true,
        reason: 'inactive_stale_token',
        refreshIfStale: true,
      }),
    );
  });

  it('retries recoverable re-login-required accounts when backoff is clear', () => {
    const requiresLogin = {
      ...createReadyAccount(),
      snapshot: {
        ...createReadyAccount().snapshot!,
        session: {
          ...createReadyAccount().snapshot!.session,
          state: 'requires_login' as const,
        },
      },
    };

    expect(
      getBackgroundCodexRefreshDecision({
        account: requiresLogin,
        authFile,
        now: Date.parse('2026-05-31T13:00:00.000Z'),
      }),
    ).toEqual(
      expect.objectContaining({
        shouldRefresh: true,
        reason: 'requires_login_stored_auth',
        forceTokenRefresh: true,
      }),
    );
  });

  it('does not recover re-login-required accounts when partition health is terminal', () => {
    const requiresLogin = {
      ...createReadyAccount(),
      snapshot: {
        ...createReadyAccount().snapshot!,
        session: {
          ...createReadyAccount().snapshot!.session,
          state: 'requires_login' as const,
        },
      },
    };

    expect(
      getBackgroundCodexRefreshDecision({
        account: requiresLogin,
        authFile: null,
        now: Date.parse('2026-05-31T13:00:00.000Z'),
        hasPartitionRecoveryCandidate: false,
      }),
    ).toEqual(
      expect.objectContaining({
        shouldRefresh: false,
        reason: 'requires_login_unrecoverable',
      }),
    );
  });

  it('tries partition recovery for re-login-required accounts even while stored-auth backoff is active', () => {
    const requiresLogin = {
      ...createReadyAccount(),
      snapshot: {
        ...createReadyAccount().snapshot!,
        session: {
          ...createReadyAccount().snapshot!.session,
          state: 'requires_login' as const,
        },
      },
    };

    expect(
      getBackgroundCodexRefreshDecision({
        account: requiresLogin,
        authFile: null,
        now: Date.parse('2026-05-31T13:00:00.000Z'),
        hasPartitionRecoveryCandidate: true,
        reloginRecoveryBackoffUntilMs: Date.parse('2026-05-31T13:30:00.000Z'),
      }),
    ).toEqual(
      expect.objectContaining({
        shouldRefresh: true,
        reason: 'requires_login_partition_recovery',
        allowPartitionRecoveryWithoutStoredAuth: true,
      }),
    );
  });

  it('skips unrecoverable re-login-required accounts while background backoff is active', () => {
    const requiresLogin = {
      ...createReadyAccount(),
      snapshot: {
        ...createReadyAccount().snapshot!,
        session: {
          ...createReadyAccount().snapshot!.session,
          state: 'requires_login' as const,
        },
      },
    };

    expect(
      getBackgroundCodexRefreshDecision({
        account: requiresLogin,
        authFile: null,
        now: Date.parse('2026-05-31T13:00:00.000Z'),
        reloginRecoveryBackoffUntilMs: Date.parse('2026-05-31T13:30:00.000Z'),
      }),
    ).toEqual(
      expect.objectContaining({
        shouldRefresh: false,
        reason: 'requires_login_backoff',
      }),
    );
  });
});
