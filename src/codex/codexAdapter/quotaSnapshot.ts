import type { CodexRateLimitsOnlySnapshot } from '../codexAppServerClient';
import type { CodexQuotaSnapshot, CodexQuotaWindow } from '../types';

function normalizeEpochMillis(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }

  return value < 1_000_000_000_000 ? value * 1000 : value;
}

function normalizeQuotaWindow(value: unknown): CodexQuotaWindow | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const window = value as {
    usedPercent?: number;
    resetsAt?: number | null;
    windowDurationMins?: number | null;
  };

  if (typeof window.usedPercent !== 'number') {
    return null;
  }

  return {
    usedPercent: window.usedPercent,
    resetsAt: normalizeEpochMillis(window.resetsAt),
    windowDurationMins:
      typeof window.windowDurationMins === 'number' ? window.windowDurationMins : null,
  };
}

const workspaceLimits = new Set([
  'workspace_member_credits_depleted',
  'workspace_owner_credits_depleted',
  'workspace_member_usage_limit_reached',
  'workspace_owner_usage_limit_reached',
]);
export function normalizeQuotaSnapshot(value: unknown): CodexQuotaSnapshot | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const snapshot = value as {
    rateLimitReachedType?: string | null;
    limitId?: string | null;
    limitName?: string | null;
    planType?: string | null;
    primary?: unknown;
    secondary?: unknown;
    credits?: { hasCredits: boolean; unlimited: boolean; balance?: string | null } | null;
  };

  return {
    ...(workspaceLimits.has(snapshot.rateLimitReachedType ?? '') && {
      workspaceLimitReached: true,
    }),
    limitId: snapshot.limitId ?? null,
    limitName: snapshot.limitName ?? null,
    planType: snapshot.planType ?? null,
    primary: normalizeQuotaWindow(snapshot.primary),
    secondary: normalizeQuotaWindow(snapshot.secondary),
    credits: snapshot.credits
      ? {
          hasCredits: snapshot.credits.hasCredits,
          unlimited: snapshot.credits.unlimited,
          balance: snapshot.credits.balance ?? null,
        }
      : null,
  };
}

export function normalizeRateLimitsSnapshot(
  input: CodexRateLimitsOnlySnapshot,
  expectedAccountId: string | null | undefined,
  measuredAt?: number,
): {
  quota: CodexQuotaSnapshot | null;
  quotaByLimitId: Record<string, CodexQuotaSnapshot> | null;
} {
  if (input.rateLimits?.accountId && input.rateLimits.accountId !== expectedAccountId) {
    return { quota: null, quotaByLimitId: null };
  }
  const quota =
    normalizeQuotaSnapshot(input.rateLimits?.rateLimits) ||
    normalizeQuotaSnapshot(input.latestRateLimitsNotification?.rateLimits);

  // Only the full response can establish a single-window plan. Missing
  // properties and a sparse event do not establish the absence of a limit.
  const full = input.rateLimits?.rateLimits;
  if (quota && full) {
    if (full.primary?.windowDurationMins === 10080 && full.secondary === null && quota.primary)
      quota.weeklyOnly = true;
    if (typeof input.rateLimits?.ordinaryUsageAllowed === 'boolean')
      quota.ordinaryUsageAllowed = input.rateLimits.ordinaryUsageAllowed;
  }
  const count = input.rateLimits?.rateLimitResetCredits?.availableCount;
  // Detail rows can be capped. Store only the authoritative account-wide count.
  if (quota && typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
    quota.availableResets = count;
  }
  const quotaByLimitId = input.rateLimits?.rateLimitsByLimitId
    ? Object.fromEntries(
        Object.entries(input.rateLimits.rateLimitsByLimitId)
          .map(([limitId, snapshot]) => [limitId, normalizeQuotaSnapshot(snapshot)])
          .filter((entry): entry is [string, CodexQuotaSnapshot] => entry[1] !== null),
      )
    : null;

  if (quota && Object.values(quotaByLimitId ?? {}).some((q) => q.workspaceLimitReached))
    quota.workspaceLimitReached = true;
  if (measuredAt) {
    for (const value of [quota, ...Object.values(quotaByLimitId ?? {})]) {
      for (const window of [value?.primary, value?.secondary]) {
        if (window) {
          window.measuredAt = measuredAt;
          window.source = full ? 'read' : 'event';
        }
      }
    }
  }
  return {
    quota,
    quotaByLimitId:
      quotaByLimitId && Object.keys(quotaByLimitId).length > 0 ? quotaByLimitId : null,
  };
}
