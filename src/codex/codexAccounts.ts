import { quotaRemaining } from './codexQuota';
import { getCodexRecordIdentityKey } from './codexIdentity';
import type { CodexAccountRecord, CodexCurrentStatus } from './types';

export function getCodexWeeklyRemainingPercent(account: CodexAccountRecord, now = Date.now()) {
  return quotaRemaining(account.snapshot, 'weekly', now);
}

function getSortableRemainingPercent(value: number | null): number {
  return value ?? 0;
}

export function getLatestAccountRefreshTime(account: CodexAccountRecord): number | null {
  return Math.max(account.lastRefreshedAt ?? 0, account.snapshot?.lastUpdatedAt ?? 0) || null;
}

function compareCodexAccountFreshness(left: CodexAccountRecord, right: CodexAccountRecord): number {
  if (left.isActive !== right.isActive) {
    return left.isActive ? -1 : 1;
  }

  const updatedAtDiff = right.updatedAt - left.updatedAt;
  if (updatedAtDiff !== 0) {
    return updatedAtDiff;
  }

  const refreshedAtDiff =
    (right.lastRefreshedAt ?? right.snapshot?.lastUpdatedAt ?? 0) -
    (left.lastRefreshedAt ?? left.snapshot?.lastUpdatedAt ?? 0);
  if (refreshedAtDiff !== 0) {
    return refreshedAtDiff;
  }

  const createdAtDiff = right.createdAt - left.createdAt;
  if (createdAtDiff !== 0) {
    return createdAtDiff;
  }

  return left.id.localeCompare(right.id);
}

export function normalizeCodexAccounts(accounts: CodexAccountRecord[]): CodexAccountRecord[] {
  const preferredByIdentityKey = new Map<string, CodexAccountRecord>();

  for (const account of accounts) {
    const identityKey = getCodexRecordIdentityKey(account);
    const existing = preferredByIdentityKey.get(identityKey);
    if (!existing || compareCodexAccountFreshness(account, existing) < 0) {
      preferredByIdentityKey.set(identityKey, account);
    }
  }

  const deduped = Array.from(preferredByIdentityKey.values());
  const activeAccounts = deduped
    .filter((account) => account.isActive)
    .sort(compareCodexAccountFreshness);
  const activeId = activeAccounts[0]?.id ?? null;

  return deduped.map((account) => ({
    ...account,
    isActive: activeId ? account.id === activeId : account.isActive,
  }));
}

export function compareCodexAccounts(
  left: CodexAccountRecord,
  right: CodexAccountRecord,
  now = Date.now(),
): number {
  if (left.isActive !== right.isActive) {
    return left.isActive ? -1 : 1;
  }

  const leftWeeklyRemaining = getCodexWeeklyRemainingPercent(left, now);
  const rightWeeklyRemaining = getCodexWeeklyRemainingPercent(right, now);
  const leftHasWeeklyCapacity = getSortableRemainingPercent(leftWeeklyRemaining) > 0;
  const rightHasWeeklyCapacity = getSortableRemainingPercent(rightWeeklyRemaining) > 0;

  if (leftHasWeeklyCapacity !== rightHasWeeklyCapacity) {
    return leftHasWeeklyCapacity ? -1 : 1;
  }

  const leftFiveHourRemaining = quotaRemaining(left.snapshot, 'fiveHours', now);
  const rightFiveHourRemaining = quotaRemaining(right.snapshot, 'fiveHours', now);
  const fiveHourDiff =
    getSortableRemainingPercent(rightFiveHourRemaining) -
    getSortableRemainingPercent(leftFiveHourRemaining);
  if (fiveHourDiff !== 0) {
    return fiveHourDiff;
  }

  const weeklyDiff =
    getSortableRemainingPercent(rightWeeklyRemaining) -
    getSortableRemainingPercent(leftWeeklyRemaining);
  if (weeklyDiff !== 0) {
    return weeklyDiff;
  }

  const timestampDiff =
    (getLatestAccountRefreshTime(right) ?? right.createdAt) -
    (getLatestAccountRefreshTime(left) ?? left.createdAt);
  if (timestampDiff !== 0) {
    return timestampDiff;
  }

  return right.createdAt - left.createdAt;
}

export function sortCodexAccounts(accounts: CodexAccountRecord[]): CodexAccountRecord[] {
  const now = Date.now();
  return [...accounts].sort((left, right) => compareCodexAccounts(left, right, now));
}

export function verifiedCodexIdentity(
  status: CodexCurrentStatus | null | undefined,
): string | null {
  if (
    !status ||
    status.fromCache !== false ||
    status.session.state !== 'ready' ||
    status.pendingRuntimeApply ||
    status.hasRuntimeMismatch ||
    status.requiresRuntimeSelection
  )
    return null;
  return status.liveAccountIdentityKey || null;
}

export function resolveLiveCodexAccount(
  accounts: CodexAccountRecord[],
  liveAccountIdentityKey: string | null | undefined,
): CodexAccountRecord | null {
  if (liveAccountIdentityKey) {
    const liveAccount =
      accounts.find((account) => getCodexRecordIdentityKey(account) === liveAccountIdentityKey) ??
      null;
    if (liveAccount) {
      return liveAccount;
    }
  }

  return accounts.find((account) => account.isActive) ?? null;
}

export function reconcileCodexAccountsWithLiveIdentity(
  accounts: CodexAccountRecord[],
  liveAccountIdentityKey: string | null | undefined,
): CodexAccountRecord[] {
  const activeAccount = resolveLiveCodexAccount(accounts, liveAccountIdentityKey);
  if (!activeAccount) {
    return accounts;
  }

  return accounts.map((account) => ({
    ...account,
    isActive: account.id === activeAccount.id,
  }));
}
