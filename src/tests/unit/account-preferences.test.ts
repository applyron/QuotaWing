import { expect, it } from 'vitest';
import {
  accountLists,
  defaultPreferences,
  emptyPreference,
  inCustomOrder,
  moveAccount,
  preferenceFor,
  preferenceKey,
  preferenceSchema,
  rotationExclusions,
} from '@/codex/accountPreferences';
import {
  collectNotifications,
  historySchema,
  notificationSchema,
} from '@/codex/accountNotifications';
import { buildDesktopSnapshot } from '@/codex/desktopSnapshot';
import { filterAndSortCodexAccounts } from '@/components/codex/accountViewModel';
import type { CodexAccountRecord } from '@/codex/types';

const now = Date.UTC(2026, 6, 20, 9);
const reset = now + 60_000;
function row(id: string, remaining = 8, weekly = 4, at = now, end = reset) {
  return {
    id,
    label: 'Name ' + id,
    accountId: 'private-' + id,
    isActive: false,
    sortOrder: Number(id),
    snapshot: {
      session: { state: 'ready' },
      lastUpdatedAt: at,
      quota: {
        limitId: 'codex',
        primary: { windowDurationMins: 300, usedPercent: 100 - remaining, resetsAt: end },
        secondary: {
          windowDurationMins: 10080,
          usedPercent: 100 - weekly,
          resetsAt: reset + 999999,
        },
      },
    },
  } as CodexAccountRecord;
}
const prefs = defaultPreferences;
const noAlert = { login: 0, low: 0, renewed: 0 };
it('groups accounts once, remembers the incident across restarts and re-arms on recovery', () => {
  const a = row('1'),
    b = row('2'),
    c = row('3');
  c.snapshot!.session.state = 'requires_login';
  const initial = collectNotifications([a, b, c], prefs, {}, now, false);
  expect(initial.counts).toEqual({ login: 1, low: 2, renewed: 0 });
  expect(notificationSchema.safeParse({ ...initial.counts, email: 'leak' }).success).toBe(false);
  const previous = historySchema.parse(JSON.parse(JSON.stringify(initial.history)));
  expect(collectNotifications([a, b, c], prefs, previous, now + 1, false).counts).toEqual(noAlert);
  const healthy = collectNotifications(
    [row('1', 60, 40), row('3', 90, 90)],
    prefs,
    previous,
    now + 2,
    false,
  );
  expect(collectNotifications([a, c], prefs, healthy.history, now + 3, false).counts).toEqual({
    login: 1,
    low: 1,
    renewed: 0,
  });
});
it('requires a fresh verified window rollover and never notifies on countdown or a stale response', () => {
  const a = row('1', 0, 50);
  const first = collectNotifications([a], prefs, {}, now, false);
  const expired = collectNotifications([a], prefs, first.history, reset, false);
  expect(expired.counts).toEqual(noAlert);
  const fresh = row('1', 92, 50, reset + 1, reset + 60000);
  const stale = structuredClone(fresh);
  stale.snapshot!.quota!.stale = true;
  expect(collectNotifications([stale], prefs, expired.history, reset + 1, false).counts).toEqual(
    noAlert,
  );
  const renewed = collectNotifications([fresh], prefs, expired.history, reset + 1, false);
  expect(renewed.counts).toEqual({ ...noAlert, renewed: 1 });
  expect(collectNotifications([fresh], prefs, renewed.history, reset + 2, false).counts).toEqual(
    noAlert,
  );
});
it('applies short and weekly thresholds independently, including zero and quiet mode', () => {
  const options = { ...prefs, notifications: { ...prefs.notifications, short: 0, weekly: 20 } };
  const accounts = [row('1', 1, 21), row('2', 1, 20), row('3', 0, 50)];
  expect(collectNotifications(accounts, options, {}, now, false).counts.low).toBe(2);
  const muted = collectNotifications(
    accounts,
    { ...options, notifications: { ...options.notifications, quiet: true } },
    {},
    now,
    false,
  );
  expect(muted.counts).toEqual(noAlert);
  expect(collectNotifications(accounts, options, muted.history, now + 1, false).counts).toEqual(
    noAlert,
  );
  expect(
    preferenceSchema.safeParse({
      ...options,
      notifications: { ...options.notifications, short: 101 },
    }).success,
  ).toBe(false);
});
it('preserves hidden order, scopes notes to identity and keeps an externally activated archive visible', () => {
  const a = row('1', 95, 95),
    b = row('2', 80, 80),
    c = row('3', 60, 60);
  const accounts = [a, b, c];
  const options = preferenceSchema.parse({
    ...prefs,
    entries: {
      [preferenceKey(a)]: { ...emptyPreference, archived: true, note: 'private' },
      [preferenceKey(c)]: { ...emptyPreference, group: 'Lab', favorite: true, tag: 'Work' },
    },
  });
  const moved = moveAccount(options, accounts, b, c);
  expect(inCustomOrder(accounts, moved)).toEqual([a, c, b]);
  expect(preferenceFor(moved, { ...a, accountId: 'other' }).note).toBe('');
  const { visible, archived } = accountLists(accounts, moved);
  expect(archived).toEqual([a]);
  const desktop = buildDesktopSnapshot({
    accounts: visible,
    now,
    language: 'en',
    live: false,
    dark: false,
    state: 'ready',
    refreshAllowed: true,
  });
  expect(desktop.recommended).toBe(b.id);
  expect(desktop.rows.map((item) => item.id)).toEqual([b.id, c.id]);
  expect(
    filterAndSortCodexAccounts(
      visible,
      { prefs: moved, query: 'work', filter: 'all', sort: 'custom', group: 'Lab', favorites: true },
      now,
    ),
  ).toEqual([c]);
  a.isActive = true;
  expect(accountLists(accounts, moved).visible).toContain(a);
  expect(collectNotifications(accounts, moved, {}, now, true).counts).toEqual(noAlert);
});

it('migrates local notes and keeps manual-only accounts visible but out of rotation', () => {
  const a = row('1'),
    b = row('2');
  const legacy = { ...emptyPreference, excludeFromRotation: undefined, note: 'saved' };
  const parsed = preferenceSchema.parse({
    ...prefs,
    entries: {
      [preferenceKey(a)]: legacy,
      [preferenceKey(b)]: { ...emptyPreference, excludeFromRotation: true },
    },
  });
  expect(preferenceFor(parsed, a)).toMatchObject({ note: 'saved', excludeFromRotation: false });
  expect(rotationExclusions(parsed)).toEqual([preferenceKey(b)]);
  expect(accountLists([a, b], parsed).visible).toEqual([a, b]);
  b.isActive = true;
  expect(rotationExclusions(parsed)).toEqual([preferenceKey(b)]);
});
