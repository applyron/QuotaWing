import type { CodexAccountRecord } from '../types';
import { preferenceKey } from '../accountPreferences';
import { recommendSwitch } from '../codexRecommendation';
import { quotaDecision, readCodexQuota } from '../codexQuota';
import type { Measurement } from './quota';

export function nextAccount(
  excluded: ReadonlySet<string>,
  rows: CodexAccountRecord[],
  now: number,
) {
  // The quota endpoint identifies the workspace by accountId, not the local row ID.
  const current = rows.find((a) => a.isActive)?.accountId;
  return recommendSwitch(
    rows.filter((a) => a.accountId !== current && !excluded.has(preferenceKey(a))),
    now,
  );
}
export function criticalPeriod(sample: Measurement | undefined, now: number) {
  const decision = quotaDecision(sample, now);
  if (!sample) return null;
  // A fully exhausted weekly limit blocks usage even with a fresh short window.
  const weeklyExhausted = readCodexQuota(sample, now).windows.some(
    (w) => w.kind === 'weekly' && w.state === 'exhausted' && w.resetsAt,
  );
  if (!decision.critical && !weeklyExhausted) return null;
  const minutes = !weeklyExhausted && decision.window === 'fiveHours' ? 300 : 10080;
  const window = [sample.quota.primary, sample.quota.secondary].find(
    (w) => w?.windowDurationMins === minutes,
  );
  return window?.resetsAt && sample.quota.limitId
    ? ([sample.quota.limitId, minutes, window.resetsAt] as const)
    : null;
}

// Consecutive live replies can disagree by one second when the server
// derives a timestamp from whole seconds remaining.
export function samePeriod(
  a: ReturnType<typeof criticalPeriod>,
  b: ReturnType<typeof criticalPeriod>,
) {
  return !!a && !!b && a[0] === b[0] && a[1] === b[1] && Math.abs(a[2] - b[2]) <= 1000;
}
