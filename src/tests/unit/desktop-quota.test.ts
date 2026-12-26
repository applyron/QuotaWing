import { describe, expect, it, vi } from 'vitest';
import { DesktopQuota, fullMeasurement } from '../../codex/desktop/quota';
import { quotaDecision, QUOTA_MAX_AGE_MS } from '../../codex/codexQuota';

const at = 1700000000000;
const scope = { account: 'user', workspace: 'team', instance: 'desktop' };
const short = (usedPercent: number, resetsAt = at + 3600000) => ({
  windowDurationMins: 300,
  usedPercent,
  resetsAt,
});
const weekly = (usedPercent: number) => ({
  windowDurationMins: 10080,
  usedPercent,
  resetsAt: at + 86400000,
});
const patch = (used: number) => ({ rateLimits: { limitId: 'codex', primary: short(used) } });
const full = (used = 94, week = 30) => ({
  accountId: scope.workspace,
  rateLimits: { ...patch(used).rateLimits, planType: 'plus', secondary: weekly(week) },
  rateLimitResetCredits: { availableCount: 2 },
  ordinaryUsageAllowed: true,
});
describe('shared desktop quota', () => {
  it.each([
    [94, 95],
    [93, 97],
    [94.99, 95],
  ])(
    'detects usage %s → %s without rounding, duplicated writes or losing metadata',
    async (before, after) => {
      const save = vi.fn(async () => {});
      const feed = new DesktopQuota(save);
      expect(feed.read(scope, full(before), at, feed.revision)?.critical).toBe(false);
      const revision = feed.revision;
      expect(feed.notify(scope, patch(after), at + 1)).toMatchObject({
        critical: true,
        window: 'fiveHours',
        weeklyRisk: false,
      });
      expect(feed.notify(scope, patch(after), at + 2)).toBeUndefined();
      feed.notify(scope, patch(before), at + 3);
      feed.notify(scope, patch(100), at - 1);
      feed.read(scope, full(before), at + 4, revision);
      await feed.settled();
      expect(save).toHaveBeenCalledTimes(2);
      expect(feed.current).toMatchObject({
        lastUpdatedAt: at + 1,
        quota: {
          availableResets: 2,
          primary: { usedPercent: after, source: 'event', measuredAt: at + 1 },
          secondary: { source: 'read', measuredAt: at },
        },
      });
    },
  );
  it('checks critical startup and keeps the weekly warning separate from the short limit', () => {
    const feed = new DesktopQuota(async () => {});
    expect(feed.read(scope, full(95), at, feed.revision)?.critical).toBe(true);
    expect(feed.read(scope, full(20, 99), at + 1, feed.revision)).toMatchObject({
      critical: false,
      weeklyRisk: true,
      eligible: false,
    });
    expect(
      feed.notify(scope, { rateLimits: { limitId: 'codex', secondary: weekly(100) } }, at + 2),
    ).toMatchObject({ critical: false, weeklyRisk: true });
    expect(quotaDecision(feed.current, at + 1 + QUOTA_MAX_AGE_MS)).toMatchObject({
      critical: false,
      weeklyRisk: true,
    });
    expect(quotaDecision(null, at)).toMatchObject({
      critical: false,
      eligible: false,
      window: null,
    });
  });
  it('requires explicit full weekly-only evidence and a known future reset', () => {
    const reading = (rateLimits: unknown) =>
      quotaDecision(fullMeasurement({ ...full(), rateLimits }, scope, at), at);
    expect(reading({ primary: weekly(95), secondary: null })).toMatchObject({
      critical: true,
      window: 'weekly',
      eligible: false,
    });
    expect(reading({ primary: weekly(89.99), secondary: null }).eligible).toBe(true);
    expect(reading({ primary: weekly(90), secondary: null }).eligible).toBe(false);
    expect(reading({ primary: weekly(95) })).toMatchObject({
      critical: false,
      window: null,
      eligible: false,
    });
    expect(reading({ secondary: weekly(95) }).critical).toBe(false);
    expect(reading({ primary: short(95, at) }).critical).toBe(false);
    expect(reading({ primary: { ...short(95), resetsAt: null } }).critical).toBe(false);
    expect(reading({ primary: short(95), secondary: null }).critical).toBe(true);
  });
  it('only accepts rollover after a verified read and rejects previous periods', () => {
    const feed = new DesktopQuota(async () => {});
    feed.read(scope, full(98), at, feed.revision);
    const next = {
      ...full(),
      rateLimits: { ...full().rateLimits, primary: short(2, at + 7200000) },
    };
    expect(feed.notify(scope, next, at + 5000)).toBeUndefined();
    expect(feed.nextRead).toBe(at + 10000);
    expect(feed.read(scope, next, at + 10000, feed.revision)?.eligible).toBe(true);
    expect(feed.notify(scope, patch(99), at + 10001)).toBeUndefined();
    expect(feed.current?.quota.primary?.usedPercent).toBe(2);
  });
  it('discards obsolete writes, out-of-scope signals and late responses across a switch', async () => {
    const save = vi.fn(async () => {});
    const feed = new DesktopQuota(save);
    feed.read(scope, full(), at, feed.revision);
    const previous = feed.revision;
    const other = { ...scope, account: 'another' };
    expect(feed.notify(other, patch(97), at + 1)).toBeUndefined();
    expect(feed.notify(scope, { ...patch(97), accountId: 'foreign' }, at + 2)).toBeUndefined();
    expect(
      feed.notify(scope, { rateLimits: { ...patch(98).rateLimits, limitId: 'other' } }, at + 3),
    ).toBeUndefined();
    feed.clear();
    feed.read(scope, full(98), at + 4, previous);
    expect(feed.current).toBeUndefined();
    expect(
      feed.read(other, { ...full(), accountId: 'foreign' }, at + 5, feed.revision),
    ).toBeUndefined();
    feed.read(other, full(10), at + 6, feed.revision);
    await feed.settled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(feed.current?.quota.primary?.usedPercent).toBe(10);
  });
  it('bounds retries, resumes controlled reads after silence and retains omitted reset credits', () => {
    const feed = new DesktopQuota(async () => {});
    feed.read(scope, full(), at, feed.revision);
    expect(feed.nextRead).toBe(at + 60000);
    for (const delay of [10, 20, 40, 80, 160, 300, 300]) {
      feed.failed(at);
      expect(feed.nextRead).toBe(at + delay * 1000);
    }
    feed.read(scope, { ...full(), rateLimitResetCredits: null }, at + 300000, feed.revision);
    expect(feed.nextRead).toBe(at + 360000);
    expect(feed.current?.quota.availableResets).toBe(2);
  });
  it('measures synchronous event-to-decision latency under repeated crossings', async () => {
    const times: number[] = [];
    let misses = 0;
    const feed = new DesktopQuota(async () => {});
    for (let i = 0; i < 2000; i++) {
      const now = at + 2 * i;
      feed.read(scope, full(i % 2 ? 93 : 94), now, feed.revision);
      const event = patch(i % 2 ? 97 : 95);
      const start = performance.now();
      const decision = feed.notify(scope, event, now + 1);
      times.push(performance.now() - start);
      if (!decision?.critical) misses++;
      if (i % 100 === 99) await feed.settled();
    }
    times.sort((a, b) => a - b);
    console.info('quota latency (ms)', {
      samples: times.length,
      misses,
      p50: times[999],
      p95: times[1899],
      max: times.at(-1),
    });
    expect(misses).toBe(0);
  });
});

it.each([
  'workspace_member_credits_depleted',
  'workspace_owner_credits_depleted',
  'workspace_member_usage_limit_reached',
  'workspace_owner_usage_limit_reached',
])('accepts %s even in a sparse premium update', (rateLimitReachedType) => {
  const feed = new DesktopQuota(async () => {});
  const event = {
    rateLimits: { limitId: 'premium', rateLimitReachedType, primary: null, secondary: null },
  };
  feed.read(scope, full(94), at, feed.revision);
  expect(feed.notify(scope, { ...event, accountId: 'different' }, at + 1)).toBeUndefined();
  expect(feed.current?.quota.workspaceLimitReached).toBeFalsy();
  expect(feed.notify(scope, event, at + 2)).toBeTruthy();
  expect(feed.current?.quota).toMatchObject({
    workspaceLimitReached: true,
    primary: { usedPercent: 94 },
    limitId: 'codex',
  });
  feed.read(scope, full(94), at + 3, feed.revision);
  expect(feed.current?.quota.workspaceLimitReached).toBe(true);
  feed.clear();
  feed.read(scope, full(94), at + 4, feed.revision);
  expect(feed.current?.quota.workspaceLimitReached).toBeFalsy();
});

it('rejects a depleted target even on a full read with healthy standard quota', () => {
  const sample = fullMeasurement(
    {
      ...full(10),
      rateLimitsByLimitId: {
        premium: { limitId: 'premium', rateLimitReachedType: 'workspace_member_credits_depleted' },
      },
    },
    scope,
    at,
  );
  expect(quotaDecision(sample, at).eligible).toBe(false);
});

it('ignores an empty credit balance and transient throttling without an explicit denial', () => {
  const feed = new DesktopQuota(async () => {});
  feed.read(scope, full(10), at, feed.revision);
  for (const rateLimitReachedType of [null, 'rate_limit_reached', 'unknown']) {
    feed.notify(
      scope,
      {
        rateLimits: {
          limitId: 'premium',
          credits: { hasCredits: false, unlimited: false, balance: '0' },
          rateLimitReachedType,
        },
      },
      at + 10,
    );
    expect(feed.current?.quota.workspaceLimitReached).toBeFalsy();
  }
});
