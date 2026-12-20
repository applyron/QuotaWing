import { observedQuotaDrop, QUOTA_MAX_AGE_MS } from '@/codex/codexQuota';
import { recommendSwitch, rankSwitchCandidates } from '@/codex/codexRecommendation';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  filterAndSortCodexAccounts,
  maskCodexAccountId,
  reconcileVisibleSelection,
} from '@/components/codex/accountViewModel';
import type { CodexAccountRecord } from '@/codex/types';

function record(index: number, overrides: Partial<CodexAccountRecord> = {}): CodexAccountRecord {
  return {
    id: `record-${index}`,
    label: `Account ${index}`,
    email: `operator${index}@example.invalid`,
    accountId: `account-identity-${index}`,
    authMode: 'chatgpt',
    workspace: null,
    isActive: false,
    sortOrder: index,
    createdAt: index,
    updatedAt: index,
    lastRefreshedAt: index,
    snapshot: {
      session: {
        state: 'ready',
        accountType: 'chatgpt',
        authMode: 'chatgptAuthTokens',
        email: null,
        planType: 'pro',
        requiresOpenaiAuth: false,
        serviceTier: null,
        agentMode: null,
        lastUpdatedAt: index,
      },
      quota: {
        limitId: null,
        limitName: null,
        planType: 'pro',
        primary: { usedPercent: index, resetsAt: null, windowDurationMins: 300 },
        secondary: { usedPercent: index * 2, resetsAt: null, windowDurationMins: 10080 },
        credits: null,
      },
      quotaByLimitId: null,
      lastUpdatedAt: index,
    },
    ...overrides,
  };
}

describe('Codex account view model', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it.each([0, 1, 12, 30])('handles %i accounts without pagination', (count) => {
    const accounts = Array.from({ length: count }, (_, index) => record(index + 1));
    expect(
      filterAndSortCodexAccounts(accounts, { query: '', filter: 'all', sort: 'recommended' }),
    ).toHaveLength(count);
  });

  it('pins the active account, then applies health before quota freshness', () => {
    const active = record(1, { isActive: true, snapshot: { ...record(1).snapshot!, quota: null } });
    const limited = record(2, {
      snapshot: {
        ...record(2).snapshot!,
        quota: {
          ...record(2).snapshot!.quota!,
          primary: { usedPercent: 95, resetsAt: null, windowDurationMins: 300 },
        },
      },
    });
    const ready = record(3);
    expect(
      filterAndSortCodexAccounts([limited, ready, active], {
        query: '',
        filter: 'all',
        sort: 'recommended',
      }).map((item) => item.id),
    ).toEqual([active.id, ready.id, limited.id]);
  });

  it('sorts swapped windows by duration and excludes stale readings from the ready filter', () => {
    const a = record(1);
    const b = record(2);
    const q = a.snapshot!.quota!;
    q.secondary!.usedPercent = 95;
    [q.primary, q.secondary] = [q.secondary, q.primary];
    const stale = record(3);
    stale.snapshot!.quota!.stale = true;
    expect(
      filterAndSortCodexAccounts([b, a, stale], { query: '', filter: 'all', sort: 'fiveHour' }),
    ).toEqual([a, b, stale]);
    expect(
      filterAndSortCodexAccounts([a, b, stale], { query: '', filter: 'all', sort: 'weekly' }),
    ).toEqual([b, a, stale]);
    expect(
      filterAndSortCodexAccounts([a, stale, b], {
        query: '',
        filter: 'ready',
        sort: 'recommended',
      }),
    ).toEqual([b]);
  });

  it('searches only label, email, and masked account identity', () => {
    const target = record(1, { accountId: 'abcd-sensitive-1234' });
    expect(maskCodexAccountId(target.accountId)).toBe('abcd••••1234');
    expect(
      filterAndSortCodexAccounts([target], { query: '••••1234', filter: 'all', sort: 'name' }),
    ).toEqual([target]);
  });

  it('filters ready, limited, and sign-in-required records independently', () => {
    const ready = record(1);
    const limited = record(2, {
      snapshot: {
        ...record(2).snapshot!,
        quota: {
          ...record(2).snapshot!.quota!,
          secondary: { usedPercent: 99, resetsAt: null, windowDurationMins: 10080 },
        },
      },
    });
    const login = record(3, {
      snapshot: {
        ...record(3).snapshot!,
        session: { ...record(3).snapshot!.session, state: 'requires_login' },
      },
    });
    expect(
      filterAndSortCodexAccounts([ready, limited, login], {
        query: '',
        filter: 'ready',
        sort: 'recommended',
      }),
    ).toEqual([ready]);
    expect(
      filterAndSortCodexAccounts([ready, limited, login], {
        query: '',
        filter: 'limited',
        sort: 'recommended',
      }),
    ).toEqual([limited]);
    expect(
      filterAndSortCodexAccounts([ready, limited, login], {
        query: '',
        filter: 'requires_login',
        sort: 'recommended',
      }),
    ).toEqual([login]);
  });

  it('keeps selection when only order changes and removes ineligible records', () => {
    const selected = new Set(['account-a', 'account-b']);

    expect([...reconcileVisibleSelection(selected, new Set(['account-b', 'account-a']))]).toEqual([
      'account-a',
      'account-b',
    ]);
    expect([...reconcileVisibleSelection(selected, new Set(['account-b']))]).toEqual(['account-b']);
  });
});

function ready(index: number, shortUsed = 20, weeklyUsed = 30) {
  const account = record(index);
  const quota = account.snapshot!.quota!;
  quota.primary = { usedPercent: shortUsed, windowDurationMins: 300, resetsAt: 5000 };
  quota.secondary = { usedPercent: weeklyUsed, windowDurationMins: 10080, resetsAt: 9000 };
  return account;
}

describe('last observed quota drop', () => {
  it('detects consumption through reordered windows including exhaustion', () => {
    const previous = ready(1).snapshot!;
    const next = ready(2, 20, 100).snapshot!;
    const q = next.quota!;
    [q.primary, q.secondary] = [q.secondary, q.primary];
    expect(observedQuotaDrop(previous, next)).toBe(2);
    expect(observedQuotaDrop(next, previous)).toBeNull();
  });

  it('does not infer usage from initial, unchanged, reset, stale or unrelated measurements', () => {
    const previous = ready(1).snapshot!;
    expect(observedQuotaDrop(null, previous)).toBeNull();
    expect(observedQuotaDrop(previous, ready(2).snapshot)).toBeNull();
    expect(observedQuotaDrop(previous, ready(2, 10).snapshot)).toBeNull();
    const next = ready(2, 50).snapshot!;
    const quota = next.quota!;
    quota.primary!.resetsAt = 7000;
    expect(observedQuotaDrop(previous, next)).toBeNull();
    quota.primary!.resetsAt = 5000;
    quota.limitId = 'different';
    expect(observedQuotaDrop(previous, next)).toBeNull();
    quota.limitId = null;
    quota.stale = true;
    expect(observedQuotaDrop(previous, next)).toBeNull();
    quota.stale = false;
    next.session.state = 'unavailable';
    expect(observedQuotaDrop(previous, next)).toBeNull();
  });
});

describe('account recommendations', () => {
  it('ranks confirmed weekly-only accounts against both limits and requires usable capacity', () => {
    const weekly = ready(2, 20, 15);
    const quota = weekly.snapshot!.quota!;
    quota.primary = quota.secondary;
    quota.secondary = null;
    quota.weeklyOnly = true;
    const pair = ready(1);
    expect(recommendSwitch([pair, weekly], 100)).toMatchObject({
      account: { id: weekly.id },
      minimum: 85,
      reason: 'quota',
    });
    quota.ordinaryUsageAllowed = false;
    expect(recommendSwitch([pair, weekly], 100)?.account.id).toBe(pair.id);
    quota.ordinaryUsageAllowed = true;
    quota.primary!.usedPercent = 90;
    expect(recommendSwitch([weekly], 100)).toBeNull();
  });
  it('excludes active, unhealthy, incomplete and critical accounts regardless of priority', () => {
    const active = ready(1);
    active.isActive = true;
    const missing = ready(2);
    missing.snapshot!.quota!.primary = null;
    const unknownReset = ready(3);
    unknownReset.snapshot!.quota!.secondary!.resetsAt = null;
    const login = ready(4);
    login.snapshot!.session.state = 'requires_login';
    const stale = ready(5);
    stale.snapshot!.quota!.stale = true;
    const ambiguous = ready(6);
    ambiguous.snapshot!.quota!.primary!.windowDurationMins = 10080;
    const invalid = [
      active,
      missing,
      unknownReset,
      login,
      stale,
      ambiguous,
      ready(7, 90),
      ready(8, 10, 100),
    ].map((account) => ({ ...account, priority: 1 }));
    expect(recommendSwitch(invalid, 100)).toBeNull();
    expect(recommendSwitch([...invalid, ready(9)], 100)).toMatchObject({
      account: { id: 'record-9' },
      reason: 'only',
    });
  });
  it('expires at reset or freshness deadline without waiting for another poll', () => {
    const account = ready(1);
    expect(recommendSwitch([account], 4999)).not.toBeNull();
    expect(recommendSwitch([account], 5000)).toBeNull();
    account.snapshot!.quota!.primary!.resetsAt = 2 * QUOTA_MAX_AGE_MS;
    account.snapshot!.quota!.secondary!.resetsAt = 3 * QUOTA_MAX_AGE_MS;
    expect(recommendSwitch([account], QUOTA_MAX_AGE_MS + 1)).toBeNull();
  });
  it('orders by priority, available quota in both periods, reset time and observed use', () => {
    const a = ready(1, 5, 60);
    const b = ready(2, 30, 30);
    const pick = () => recommendSwitch([a, b], 100);
    expect(pick()).toMatchObject({ account: b, reason: 'quota', minimum: 70 });
    a.priority = 1;
    expect(pick()).toMatchObject({ account: a, reason: 'priority' });
    a.priority = 0;
    a.snapshot!.quota = structuredClone(b.snapshot!.quota);
    b.snapshot!.quota!.secondary!.resetsAt = 8000;
    expect(pick()).toMatchObject({ account: b, reason: 'reset' });
    b.snapshot!.quota!.secondary!.resetsAt = 9000;
    a.lastQuotaDropAt = 70;
    b.lastQuotaDropAt = 40;
    expect(pick()).toMatchObject({ account: b, reason: 'usage' });
    expect(
      filterAndSortCodexAccounts([a, b], { query: '', filter: 'all', sort: 'recommended' }, 100),
    ).toEqual([b, a]);
  });
  it('keeps ties stable when any last use is unknown', () => {
    const a = ready(1);
    const b = ready(2);
    const c = ready(3);
    a.lastQuotaDropAt = 90;
    b.lastQuotaDropAt = 40;
    for (const order of [
      [a, b, c],
      [b, c, a],
      [c, a, b],
    ]) {
      expect(rankSwitchCandidates(order, 100).map((item) => item.account)).toEqual([a, b, c]);
      expect(recommendSwitch(order, 100)?.reason).toBe('tie');
    }
  });
});
