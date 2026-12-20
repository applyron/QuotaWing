import { readCodexQuota } from '../codexQuota';
import { getCodexPlanTypeHint } from '../codexAuth';
import { isTerminalCodexAuthError } from '../codexAuthErrors';
import { hasUsableCodexAuth, shouldRefreshCodexManagedAuth } from '../codexAuthFreshness';
import { normalizeCodexAuthMode } from './status';
import { getPreferredCodexEmail } from './accountIdentity';
import type {
  CodexAccountRecord,
  CodexAccountSnapshot,
  CodexAuthFile,
  CodexCurrentStatus,
} from '../types';

export type BackgroundCodexRefreshReason =
  | 'active_stale_token'
  | 'inactive_stale_token'
  | 'ready_partition_recovery'
  | 'requires_login_stored_auth'
  | 'requires_login_partition_recovery'
  | 'fresh'
  | 'quota_probe'
  | 'missing_auth'
  | 'requires_login_unrecoverable'
  | 'requires_login_backoff';

export interface BackgroundCodexRefreshDecision {
  shouldRefresh: boolean;
  reason: BackgroundCodexRefreshReason;
  forceTokenRefresh: boolean;
  refreshIfStale: boolean;
  allowPartitionRecoveryWithoutStoredAuth: boolean;
}

const BACKGROUND_RELOGIN_RECOVERY_BACKOFF_MS = 30 * 60 * 1000;
const backgroundRecoveryBackoffUntilByAccountId = new Map<string, number>();

export function getBackgroundRecoveryBackoffUntil(accountId: string): number {
  return backgroundRecoveryBackoffUntilByAccountId.get(accountId) ?? 0;
}

export function markBackgroundRecoveryBackoff(accountId: string, now = Date.now()): void {
  backgroundRecoveryBackoffUntilByAccountId.set(
    accountId,
    now + BACKGROUND_RELOGIN_RECOVERY_BACKOFF_MS,
  );
}

export function clearBackgroundRecoveryBackoff(accountId: string): void {
  backgroundRecoveryBackoffUntilByAccountId.delete(accountId);
}

export function resetBackgroundCodexRefreshStateForTests(): void {
  backgroundRecoveryBackoffUntilByAccountId.clear();
}

function createBackgroundRefreshDecision(
  input: Partial<BackgroundCodexRefreshDecision> &
    Pick<BackgroundCodexRefreshDecision, 'shouldRefresh' | 'reason'>,
): BackgroundCodexRefreshDecision {
  return {
    forceTokenRefresh: false,
    refreshIfStale: false,
    allowPartitionRecoveryWithoutStoredAuth: false,
    ...input,
  };
}

export function getBackgroundCodexRefreshDecision(input: {
  account: CodexAccountRecord;
  authFile: CodexAuthFile | null | undefined;
  now?: number;
  hasPartitionRecoveryCandidate?: boolean;
  reloginRecoveryBackoffUntilMs?: number | null;
}): BackgroundCodexRefreshDecision {
  const now = input.now ?? Date.now();
  const state = input.account.snapshot?.session.state ?? 'ready';
  const hasUsableAuth = hasUsableCodexAuth(input.authFile);
  const hasPartitionRecoveryCandidate = input.hasPartitionRecoveryCandidate === true;

  if (state === 'requires_login') {
    if (hasPartitionRecoveryCandidate) {
      return createBackgroundRefreshDecision({
        shouldRefresh: true,
        reason: 'requires_login_partition_recovery',
        allowPartitionRecoveryWithoutStoredAuth: !hasUsableAuth,
      });
    }
    const backoffUntil = input.reloginRecoveryBackoffUntilMs ?? 0;
    if (backoffUntil > now) {
      return createBackgroundRefreshDecision({
        shouldRefresh: false,
        reason: 'requires_login_backoff',
      });
    }
    if (hasUsableAuth) {
      return createBackgroundRefreshDecision({
        shouldRefresh: true,
        reason: 'requires_login_stored_auth',
        forceTokenRefresh: true,
      });
    }
    return createBackgroundRefreshDecision({
      shouldRefresh: false,
      reason: 'requires_login_unrecoverable',
    });
  }

  if (!hasUsableAuth) {
    if (hasPartitionRecoveryCandidate) {
      return createBackgroundRefreshDecision({
        shouldRefresh: true,
        reason: 'ready_partition_recovery',
        allowPartitionRecoveryWithoutStoredAuth: true,
      });
    }
    return createBackgroundRefreshDecision({ shouldRefresh: false, reason: 'missing_auth' });
  }

  if (shouldRefreshCodexManagedAuth(input.authFile, { now })) {
    return createBackgroundRefreshDecision({
      shouldRefresh: true,
      reason: input.account.isActive ? 'active_stale_token' : 'inactive_stale_token',
      refreshIfStale: true,
    });
  }
  // The live status probe already syncs the active account before the pool pass.
  if (
    input.account.isActive &&
    input.account.snapshot?.quota &&
    now - input.account.snapshot.lastUpdatedAt < 60_000 &&
    readCodexQuota(input.account.snapshot, now).windows.every(({ remaining }) => remaining !== null)
  ) {
    return createBackgroundRefreshDecision({ shouldRefresh: false, reason: 'fresh' });
  }
  return createBackgroundRefreshDecision({ shouldRefresh: true, reason: 'quota_probe' });
}

export function shouldSkipBackgroundAccountRefresh(account: CodexAccountRecord): boolean {
  return !account.isActive || account.snapshot?.session.state === 'requires_login';
}

export function shouldQuarantineAccountForRelogin(error: unknown): boolean {
  return isTerminalCodexAuthError(error);
}

export function createReloginRequiredSnapshot(account: CodexAccountRecord): CodexAccountSnapshot {
  const lastUpdatedAt = Date.now();
  const previousSession = account.snapshot?.session;
  return {
    session: {
      state: 'requires_login',
      accountType: previousSession?.accountType ?? null,
      authMode: normalizeCodexAuthMode(account.authMode) ?? previousSession?.authMode ?? null,
      email: account.email ?? previousSession?.email ?? null,
      planType: previousSession?.planType ?? null,
      requiresOpenaiAuth: true,
      serviceTier: previousSession?.serviceTier ?? null,
      agentMode: previousSession?.agentMode ?? null,
      lastUpdatedAt,
    },
    quota: account.snapshot?.quota ? { ...account.snapshot.quota, stale: true } : null,
    quotaByLimitId: account.snapshot?.quotaByLimitId ?? null,
    lastUpdatedAt,
  };
}

export function toStoredSnapshot(status: CodexCurrentStatus): CodexAccountSnapshot {
  return {
    session: status.session,
    quota: status.quota,
    quotaByLimitId: status.quotaByLimitId,
    lastUpdatedAt: status.lastUpdatedAt,
  };
}

export function createNonDestructiveStoredSnapshot(
  account: CodexAccountRecord,
  status: CodexCurrentStatus,
): CodexAccountSnapshot {
  const nextSnapshot = toStoredSnapshot(status);
  const previousSnapshot = account.snapshot;
  if (status.session.state !== 'ready' && previousSnapshot) {
    return {
      ...nextSnapshot,
      session: {
        ...nextSnapshot.session,
        accountType: nextSnapshot.session.accountType ?? previousSnapshot.session.accountType,
        authMode: nextSnapshot.session.authMode ?? previousSnapshot.session.authMode,
        email: nextSnapshot.session.email ?? previousSnapshot.session.email ?? account.email,
        planType: nextSnapshot.session.planType ?? previousSnapshot.session.planType,
        serviceTier: nextSnapshot.session.serviceTier ?? previousSnapshot.session.serviceTier,
        agentMode: nextSnapshot.session.agentMode ?? previousSnapshot.session.agentMode,
      },
      quota: previousSnapshot.quota ? { ...previousSnapshot.quota, stale: true } : null,
      quotaByLimitId: previousSnapshot.quotaByLimitId,
    };
  }
  if (!nextSnapshot.quota && previousSnapshot?.quota) {
    return {
      ...nextSnapshot,
      quota: { ...previousSnapshot.quota, stale: true },
      quotaByLimitId: previousSnapshot.quotaByLimitId,
    };
  }
  return nextSnapshot;
}

export function createStoredSnapshotFromAuthFile(
  authFile: CodexAuthFile,
  status?: CodexCurrentStatus | null,
): CodexAccountSnapshot {
  if (status?.session.state === 'ready') {
    return toStoredSnapshot(status);
  }
  const lastUpdatedAt = Date.now();
  if (status) {
    return {
      session: {
        ...status.session,
        accountType: status.session.accountType ?? (authFile.tokens ? 'chatgpt' : null),
        authMode:
          normalizeCodexAuthMode(status.session.authMode) ??
          normalizeCodexAuthMode(authFile.auth_mode),
        email: getPreferredCodexEmail(authFile, status.session.email),
        planType: status.session.planType ?? getCodexPlanTypeHint(authFile) ?? null,
      },
      quota: status.quota,
      quotaByLimitId: status.quotaByLimitId,
      lastUpdatedAt: status.lastUpdatedAt,
    };
  }
  return {
    session: {
      state: 'ready',
      accountType: 'chatgpt',
      authMode: normalizeCodexAuthMode(authFile.auth_mode) ?? 'chatgpt',
      email: getPreferredCodexEmail(authFile, null),
      planType: getCodexPlanTypeHint(authFile) ?? null,
      requiresOpenaiAuth: true,
      serviceTier: null,
      agentMode: null,
      lastUpdatedAt,
    },
    quota: null,
    quotaByLimitId: null,
    lastUpdatedAt,
  };
}
