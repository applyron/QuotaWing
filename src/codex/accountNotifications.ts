import { z } from 'zod';
import { preferenceFor, preferenceKey, type Preferences } from './accountPreferences';
import { readCodexQuota } from './codexQuota';
import type { CodexAccountRecord } from './types';

const observation = z.object({
  at: z.number(),
  reset: z.number().nullable(),
  remaining: z.number(),
  low: z.boolean(),
});
export const historySchema = z.record(
  z.string(),
  z.object({
    login: z.boolean(),
    windows: z.record(z.string(), observation),
  }),
);
type NotificationHistory = z.infer<typeof historySchema>;
const count = z.int().nonnegative();
export const notificationSchema = z.strictObject({ low: count, renewed: count, login: count });
export type NotificationCounts = z.infer<typeof notificationSchema>;

export function collectNotifications(
  accounts: CodexAccountRecord[],
  prefs: Preferences,
  previous: NotificationHistory,
  now: number,
  activeNeedsLogin: boolean,
) {
  const settings = prefs.notifications;
  const counts: NotificationCounts = { low: 0, renewed: 0, login: 0 };
  const history: NotificationHistory = {};
  const signIns: CodexAccountRecord[] = [];
  for (const account of accounts) {
    const key = preferenceKey(account);
    const before = previous[key];
    const snapshot = account.snapshot;
    const muted = settings.quiet || preferenceFor(prefs, account).archived;
    const login =
      snapshot?.session.state === 'requires_login' || (account.isActive && activeNeedsLogin);
    const windows = { ...before?.windows };
    history[key] = {
      login: login || (snapshot?.session.state !== 'ready' && !!before?.login),
      windows,
    };
    if (login) {
      if (!muted && settings.login && !before?.login) signIns.push(account);
      continue;
    }
    if (snapshot?.session.state !== 'ready') continue;
    const readings = readCodexQuota(snapshot, now).windows;
    let low = false;
    let renewed = false;
    for (const reading of readings) {
      if (reading.remaining === null || reading.state === 'missing' || reading.state === 'stale')
        continue;
      const id = JSON.stringify([snapshot.quota?.limitId, reading.minutes]);
      const prior = windows[id];
      const at = snapshot.lastUpdatedAt;
      if (prior && prior.at > at) continue;
      const threshold = reading.kind === 'weekly' ? settings.weekly : settings.short;
      const below = reading.remaining <= threshold;
      // A countdown expiring, a stale reading or a corrected percentage is not a reset.
      const rolled =
        prior?.reset != null &&
        reading.resetsAt !== null &&
        at >= prior.reset &&
        reading.resetsAt > prior.reset;
      if (rolled && prior.remaining < 100 && reading.remaining > 0) renewed = true;
      if (below && (!prior?.low || rolled)) low = true;
      windows[id] = { at, reset: reading.resetsAt, remaining: reading.remaining, low: below };
    }
    if (!muted && settings.low && low) counts.low++;
    if (!muted && settings.renewed && renewed) counts.renewed++;
  }
  counts.login = signIns.length;
  return { counts, history, signIns };
}
