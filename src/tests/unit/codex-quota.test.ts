import { describe, expect, it } from 'vitest';
import { readCodexQuota, QUOTA_MAX_AGE_MS, quotaRemaining } from '../../codex/codexQuota';
import { normalizeRateLimitsSnapshot } from '../../codex/codexAdapter/quotaSnapshot';
import { formatQuota } from '../../localization/quota';
import { CodexQuotaSnapshotSchema } from '../../codex/schemas';

const now = Date.UTC(2026, 6, 20, 12);
function snapshot(availableCount = 2, accountId = 'test') {
  const input = {
    rateLimits: {
      accountId,
      rateLimitResetCredits: { availableCount, credits: [{ id: 'should-not-be-stored' }] },
      rateLimits: {
        primary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: now / 1000 + 86400 },
        secondary: { usedPercent: 10, windowDurationMins: 300, resetsAt: now + 5000 },
        credits: { hasCredits: true, unlimited: false, balance: '999' },
      },
    },
    latestRateLimitsNotification: null,
    authError: null,
  };
  return { ...normalizeRateLimitsSnapshot(input, 'test'), lastUpdatedAt: now };
}

describe('Codex quota readings', () => {
  it('orders by actual duration and normalizes second and millisecond reset times', () => {
    const source = snapshot();
    const { windows } = readCodexQuota(source, now);
    expect(windows.map((w) => [w.kind, w.remaining, w.resetsAt])).toEqual([
      ['fiveHours', 90, now + 5000],
      ['weekly', 40, now + 86400000],
    ]);
    expect(quotaRemaining(source, 'weekly', now)).toBe(40);
    expect(formatQuota(windows[0], 'tr')).toMatchObject({ label: '5 saat', value: '%90' });
    expect(formatQuota(windows[1], 'en')).toMatchObject({ label: 'Weekly', value: '40%' });
  });
  it('labels custom windows and preserves unknown durations without guessing from position', () => {
    const source = snapshot();
    source.quota!.secondary!.windowDurationMins = 90;
    source.quota!.primary!.windowDurationMins = null;
    const { windows } = readCodexQuota(source, now);
    expect(formatQuota(windows[0], 'tr').label).toBe('90 dakika');
    expect(formatQuota(windows[1], 'en')).toMatchObject({
      label: 'Quota',
      reset: expect.stringContaining('Resets'),
    });
    expect(quotaRemaining(source, 'fiveHours', now)).toBeNull();
  });
  it('never equates absent, stale or fractional data with exhausted quota', () => {
    const source = snapshot();
    source.quota!.secondary!.usedPercent = 99.99;
    expect(readCodexQuota(source, now)).toMatchObject({ state: 'current', limited: true });
    source.quota!.secondary!.usedPercent = 100;
    expect(readCodexQuota(source, now)).toMatchObject({ state: 'exhausted', limited: true });
    expect(readCodexQuota(source, now + 5000)).toMatchObject({
      state: 'stale',
      limited: false,
      availableResets: null,
    });
    expect(quotaRemaining(source, 'fiveHours', now + 5000)).toBeNull();
    expect(quotaRemaining(source, 'weekly', now + 5000)).toBe(40);
    expect(quotaRemaining(source, 'weekly', now + QUOTA_MAX_AGE_MS)).toBeNull();
    expect(readCodexQuota(null, now)).toMatchObject({
      state: 'missing',
      limited: false,
      availableResets: null,
    });
    source.quota!.secondary!.usedPercent = Number.NaN;
    expect(readCodexQuota(source, now).state).toBe('missing');
  });
  it.each([0, 2, 7])(
    'preserves the authoritative count %i across the IPC schema without credit details',
    (count) => {
      const source = snapshot(count);
      const quota = CodexQuotaSnapshotSchema.parse(source.quota);
      expect(readCodexQuota({ ...source, quota }, now).availableResets).toBe(count);
      expect(JSON.stringify(quota)).not.toContain('should-not-be-stored');
      expect(
        readCodexQuota({ ...source, quota: { ...quota, stale: true } }, now).availableResets,
      ).toBeNull();
      expect(
        readCodexQuota({ ...source, session: { state: 'requires_login' } }, now).availableResets,
      ).toBeNull();
    },
  );
  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1])('ignores invalid counts %s', (count) => {
    expect(readCodexQuota(snapshot(count), now).availableResets).toBeNull();
  });
  it('rejects mismatched accounts and never infers reset count from a notification or credit balance', () => {
    expect(snapshot(5, 'different').quota).toBeNull();
    const source = normalizeRateLimitsSnapshot(
      {
        rateLimits: null,
        authError: null,
        latestRateLimitsNotification: {
          rateLimits: { credits: { hasCredits: true, unlimited: false, balance: '4' } },
        },
      },
      'test',
    );
    expect(readCodexQuota({ ...source, lastUpdatedAt: now }, now).availableResets).toBeNull();
  });
});
