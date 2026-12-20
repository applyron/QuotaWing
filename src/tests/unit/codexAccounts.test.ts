import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import {
  getCodexWeeklyRemainingPercent,
  normalizeCodexAccounts,
  reconcileCodexAccountsWithLiveIdentity,
  resolveLiveCodexAccount,
  sortCodexAccounts,
} from '../../codex/codexAccounts';
import type { CodexAccountRecord } from '../../codex/types';

function createDefaultSnapshot(
  accountId: string,
  email: string,
  lastUpdatedAt: number,
): NonNullable<CodexAccountRecord['snapshot']> {
  return {
    session: {
      state: 'ready',
      accountType: 'chatgpt',
      authMode: 'chatgpt',
      email,
      planType: 'team',
      requiresOpenaiAuth: false,
      serviceTier: 'flex',
      agentMode: 'full-access',
      lastUpdatedAt,
    },
    quota: {
      limitId: accountId,
      limitName: null,
      planType: 'team',
      primary: {
        usedPercent: 10,
        resetsAt: null,
        windowDurationMins: 300,
      },
      secondary: {
        usedPercent: 50,
        resetsAt: null,
        windowDurationMins: 10080,
      },
      credits: null,
    },
    quotaByLimitId: null,
    lastUpdatedAt,
  };
}

function createAccount(
  overrides: Partial<CodexAccountRecord> & Pick<CodexAccountRecord, 'id' | 'accountId'>,
): CodexAccountRecord {
  const createdAt = overrides.createdAt ?? 1;
  const email = overrides.email ?? `${overrides.accountId}@example.com`;
  return {
    id: overrides.id,
    email,
    label: overrides.label ?? null,
    accountId: overrides.accountId,
    authMode: overrides.authMode ?? 'chatgpt',
    workspace: overrides.workspace ?? null,
    isActive: overrides.isActive ?? false,
    sortOrder: overrides.sortOrder ?? 0,
    createdAt,
    updatedAt: overrides.updatedAt ?? createdAt,
    lastRefreshedAt: overrides.lastRefreshedAt ?? createdAt,
    snapshot:
      overrides.snapshot ??
      createDefaultSnapshot(overrides.accountId, email, overrides.lastRefreshedAt ?? createdAt),
  };
}

describe('codexAccounts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it('keeps active accounts first and then uses weekly remaining percent when five-hour limits match', () => {
    const active = createAccount({
      id: 'active',
      accountId: 'acc-active',
      isActive: true,
      lastRefreshedAt: 10,
      createdAt: 10,
    });
    const highWeekly = createAccount({
      id: 'high',
      accountId: 'acc-high',
      lastRefreshedAt: 20,
      createdAt: 20,
      snapshot: {
        ...active.snapshot!,
        quota: {
          ...active.snapshot!.quota!,
          secondary: {
            usedPercent: 5,
            resetsAt: null,
            windowDurationMins: 10080,
          },
        },
        lastUpdatedAt: 20,
      },
    });
    const lowWeekly = createAccount({
      id: 'low',
      accountId: 'acc-low',
      lastRefreshedAt: 30,
      createdAt: 30,
      snapshot: {
        ...active.snapshot!,
        quota: {
          ...active.snapshot!.quota!,
          secondary: {
            usedPercent: 60,
            resetsAt: null,
            windowDurationMins: 10080,
          },
        },
        lastUpdatedAt: 30,
      },
    });

    expect(sortCodexAccounts([lowWeekly, highWeekly, active]).map((account) => account.id)).toEqual(
      ['active', 'high', 'low'],
    );
  });

  it('keeps weekly-depleted accounts below weekly-available accounts even with higher five-hour capacity', () => {
    const weeklyAvailable = createAccount({
      id: 'weekly-available',
      accountId: 'acc-weekly-available',
      lastRefreshedAt: 20,
      snapshot: {
        ...createDefaultSnapshot('acc-weekly-available', 'available@example.com', 20),
        quota: {
          ...createDefaultSnapshot('acc-weekly-available', 'available@example.com', 20).quota!,
          primary: {
            usedPercent: 90,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: {
            usedPercent: 99,
            resetsAt: null,
            windowDurationMins: 10080,
          },
        },
        lastUpdatedAt: 20,
      },
    });
    const weeklyDepleted = createAccount({
      id: 'weekly-depleted',
      accountId: 'acc-weekly-depleted',
      lastRefreshedAt: 30,
      snapshot: {
        ...createDefaultSnapshot('acc-weekly-depleted', 'depleted@example.com', 30),
        quota: {
          ...createDefaultSnapshot('acc-weekly-depleted', 'depleted@example.com', 30).quota!,
          primary: {
            usedPercent: 0,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: {
            usedPercent: 100,
            resetsAt: null,
            windowDurationMins: 10080,
          },
        },
        lastUpdatedAt: 30,
      },
    });

    expect(
      sortCodexAccounts([weeklyDepleted, weeklyAvailable]).map((account) => account.id),
    ).toEqual(['weekly-available', 'weekly-depleted']);
  });

  it('sorts weekly-available accounts by five-hour remaining percent before weekly remaining percent', () => {
    const higherFiveHour = createAccount({
      id: 'higher-five-hour',
      accountId: 'acc-higher-five-hour',
      snapshot: {
        ...createDefaultSnapshot('acc-higher-five-hour', 'higher-five@example.com', 10),
        quota: {
          ...createDefaultSnapshot('acc-higher-five-hour', 'higher-five@example.com', 10).quota!,
          primary: {
            usedPercent: 10,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: {
            usedPercent: 80,
            resetsAt: null,
            windowDurationMins: 10080,
          },
        },
        lastUpdatedAt: 10,
      },
    });
    const higherWeekly = createAccount({
      id: 'higher-weekly',
      accountId: 'acc-higher-weekly',
      snapshot: {
        ...createDefaultSnapshot('acc-higher-weekly', 'higher-weekly@example.com', 20),
        quota: {
          ...createDefaultSnapshot('acc-higher-weekly', 'higher-weekly@example.com', 20).quota!,
          primary: {
            usedPercent: 60,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: {
            usedPercent: 10,
            resetsAt: null,
            windowDurationMins: 10080,
          },
        },
        lastUpdatedAt: 20,
      },
    });

    expect(sortCodexAccounts([higherWeekly, higherFiveHour]).map((account) => account.id)).toEqual([
      'higher-five-hour',
      'higher-weekly',
    ]);
  });

  it('uses freshness only after five-hour and weekly remaining percent are equal', () => {
    const stale = createAccount({
      id: 'stale',
      accountId: 'acc-stale',
      lastRefreshedAt: 10,
      createdAt: 10,
    });
    const fresh = createAccount({
      id: 'fresh',
      accountId: 'acc-fresh',
      lastRefreshedAt: 20,
      createdAt: 20,
      snapshot: {
        ...stale.snapshot!,
        lastUpdatedAt: 20,
      },
    });

    expect(sortCodexAccounts([stale, fresh]).map((account) => account.id)).toEqual([
      'fresh',
      'stale',
    ]);
  });

  it('pushes accounts without weekly quota below those with weekly quota', () => {
    const withoutWeekly = createAccount({
      id: 'no-weekly',
      accountId: 'acc-noweekly',
      lastRefreshedAt: 100,
      snapshot: {
        ...createDefaultSnapshot('acc-noweekly', 'acc-noweekly@example.com', 100),
        quota: {
          ...createDefaultSnapshot('acc-noweekly', 'acc-noweekly@example.com', 100).quota!,
          secondary: null,
        },
        lastUpdatedAt: 100,
      },
    });
    const withWeekly = createAccount({
      id: 'with-weekly',
      accountId: 'acc-weekly',
      lastRefreshedAt: 50,
    });

    expect(sortCodexAccounts([withoutWeekly, withWeekly]).map((account) => account.id)).toEqual([
      'with-weekly',
      'no-weekly',
    ]);
    expect(getCodexWeeklyRemainingPercent(withoutWeekly)).toBeNull();
  });

  it('treats missing weekly quota and depleted weekly quota as the same lower group', () => {
    const withoutWeekly = createAccount({
      id: 'no-weekly',
      accountId: 'acc-noweekly',
      snapshot: {
        ...createDefaultSnapshot('acc-noweekly', 'acc-noweekly@example.com', 10),
        quota: {
          ...createDefaultSnapshot('acc-noweekly', 'acc-noweekly@example.com', 10).quota!,
          primary: {
            usedPercent: 10,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: null,
        },
        lastUpdatedAt: 10,
      },
    });
    const depletedWeekly = createAccount({
      id: 'depleted-weekly',
      accountId: 'acc-depleted-weekly',
      snapshot: {
        ...createDefaultSnapshot('acc-depleted-weekly', 'acc-depleted-weekly@example.com', 20),
        quota: {
          ...createDefaultSnapshot('acc-depleted-weekly', 'acc-depleted-weekly@example.com', 20)
            .quota!,
          primary: {
            usedPercent: 80,
            resetsAt: null,
            windowDurationMins: 300,
          },
          secondary: {
            usedPercent: 100,
            resetsAt: null,
            windowDurationMins: 10080,
          },
        },
        lastUpdatedAt: 20,
      },
    });

    expect(sortCodexAccounts([depletedWeekly, withoutWeekly]).map((account) => account.id)).toEqual(
      ['no-weekly', 'depleted-weekly'],
    );
  });

  it('deduplicates duplicated account ids and keeps only the freshest active record', () => {
    const staleDuplicate = createAccount({
      id: 'dup-old',
      accountId: 'acc-duplicate',
      email: 'active@example.com',
      isActive: false,
      createdAt: 10,
      updatedAt: 10,
      lastRefreshedAt: 10,
    });
    const freshDuplicate = createAccount({
      id: 'dup-new',
      accountId: 'acc-duplicate',
      email: 'active@example.com',
      isActive: true,
      createdAt: 20,
      updatedAt: 30,
      lastRefreshedAt: 30,
    });
    const inactiveDifferentAccount = createAccount({
      id: 'other',
      accountId: 'acc-other',
      email: 'other@example.com',
      isActive: true,
      createdAt: 15,
      updatedAt: 15,
      lastRefreshedAt: 15,
    });

    const normalized = normalizeCodexAccounts([
      staleDuplicate,
      freshDuplicate,
      inactiveDifferentAccount,
    ]);

    expect(normalized).toHaveLength(2);
    expect(normalized.filter((account) => account.accountId === 'acc-duplicate')).toHaveLength(1);
    expect(normalized.find((account) => account.id === 'dup-new')?.isActive).toBe(true);
    expect(normalized.find((account) => account.id === 'other')?.isActive).toBe(false);
  });

  it('prefers the live runtime identity over the stored active record', () => {
    const staleActive = createAccount({
      id: 'stale-active',
      accountId: 'acc-stale',
      isActive: true,
    });
    const liveAccount = createAccount({
      id: 'live-account',
      accountId: 'acc-live',
      isActive: false,
    });

    expect(resolveLiveCodexAccount([staleActive, liveAccount], 'acc-live')?.id).toBe(
      'live-account',
    );
    expect(reconcileCodexAccountsWithLiveIdentity([staleActive, liveAccount], 'acc-live')).toEqual([
      { ...staleActive, isActive: false },
      { ...liveAccount, isActive: true },
    ]);
  });

  it('falls back to the stored active record when the live identity is unavailable', () => {
    const staleActive = createAccount({
      id: 'stale-active',
      accountId: 'acc-stale',
      isActive: true,
    });
    const standby = createAccount({
      id: 'standby',
      accountId: 'acc-standby',
      isActive: false,
    });

    expect(resolveLiveCodexAccount([staleActive, standby], null)?.id).toBe('stale-active');
    expect(reconcileCodexAccountsWithLiveIdentity([staleActive, standby], null)).toEqual([
      staleActive,
      standby,
    ]);
  });
});
