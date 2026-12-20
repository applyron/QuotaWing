import {
  accountSorts,
  inCustomOrder,
  preferenceFor,
  type Preferences,
} from '@/codex/accountPreferences';
import { getCodexHealthState, type CodexHealthState } from '@/codex/codexHealth';
import { compareCodexAccounts, getLatestAccountRefreshTime } from '@/codex/codexAccounts';
import { rankSwitchCandidates } from '@/codex/codexRecommendation';
import { quotaRemaining } from '@/codex/codexQuota';
import type { CodexAccountRecord } from '@/codex/types';

export type CodexAccountFilter = 'all' | 'ready' | 'limited' | 'requires_login';
export type CodexAccountSort = (typeof accountSorts)[number];

export function reconcileVisibleSelection(
  selectedIds: ReadonlySet<string>,
  eligibleIds: ReadonlySet<string>,
): Set<string> {
  return new Set([...selectedIds].filter((id) => eligibleIds.has(id)));
}

export function maskCodexAccountId(accountId: string): string {
  const normalized = accountId.trim();
  if (normalized.length <= 8) {
    return normalized;
  }
  return `${normalized.slice(0, 4)}••••${normalized.slice(-4)}`;
}

function getAccountHealthFilterState(
  account: CodexAccountRecord,
  now = Date.now(),
): CodexAccountFilter | 'attention' {
  if (account.snapshot?.session.state === 'requires_login') {
    return 'requires_login';
  }
  return getCodexHealthState(account, now);
}

function healthRank(health: CodexHealthState): number {
  if (health === 'ready') return 0;
  if (health === 'limited') return 1;
  return 2;
}

function compareRecommendedAccounts(
  left: CodexAccountRecord,
  right: CodexAccountRecord,
  now = Date.now(),
): number {
  if (left.isActive !== right.isActive) return left.isActive ? -1 : 1;
  const healthDelta =
    healthRank(getCodexHealthState(left, now)) - healthRank(getCodexHealthState(right, now));
  if (healthDelta !== 0) return healthDelta;
  return compareCodexAccounts(left, right, now);
}

export function filterAndSortCodexAccounts(
  accounts: CodexAccountRecord[],
  options: {
    query: string;
    filter: CodexAccountFilter;
    sort: CodexAccountSort;
    prefs?: Preferences;
    favorites?: boolean;
    group?: string;
  },
  now = Date.now(),
): CodexAccountRecord[] {
  const query = options.query.trim().toLocaleLowerCase();
  const filtered = accounts.filter((account) => {
    if (options.filter !== 'all' && getAccountHealthFilterState(account, now) !== options.filter) {
      return false;
    }
    const entry = options.prefs && preferenceFor(options.prefs, account);
    if (options.favorites && !entry?.favorite) return false;
    if (options.group && entry?.group !== options.group) return false;
    if (!query) return true;
    return [
      entry?.group,
      entry?.tag,
      account.label,
      account.email,
      maskCodexAccountId(account.accountId),
    ]
      .filter(Boolean)
      .some((value) => String(value).toLocaleLowerCase().includes(query));
  });

  if (options.sort === 'custom' && options.prefs) return inCustomOrder(filtered, options.prefs);
  const ranks = new Map(
    options.sort === 'recommended'
      ? rankSwitchCandidates(filtered, now).map(({ account }, index) => [account.id, index])
      : [],
  );
  return filtered.sort((left, right) => {
    switch (options.sort) {
      case 'fiveHour':
      case 'weekly': {
        const kind = options.sort === 'weekly' ? 'weekly' : 'fiveHours';
        return (
          (quotaRemaining(right.snapshot, kind, now) ?? -1) -
          (quotaRemaining(left.snapshot, kind, now) ?? -1)
        );
      }
      case 'updated':
        return (getLatestAccountRefreshTime(right) ?? 0) - (getLatestAccountRefreshTime(left) ?? 0);
      case 'name':
        return (left.label || left.email || left.accountId).localeCompare(
          right.label || right.email || right.accountId,
        );
      default:
        if (!left.isActive && !right.isActive) {
          const delta = (ranks.get(left.id) ?? ranks.size) - (ranks.get(right.id) ?? ranks.size);
          if (delta) return delta;
        }
        return compareRecommendedAccounts(left, right, now);
    }
  });
}
