import { getCodexRemainingRequestPercent, getCodexWindowKind } from './codexMetadata';
import type { CodexQuotaSnapshot, CodexQuotaWindow } from './types';

export const QUOTA_MAX_AGE_MS = 10 * 60_000;
export type QuotaSource = {
  session?: { state: string };
  quota: CodexQuotaSnapshot | null;
  lastUpdatedAt: number | null;
};
type QuotaState = 'missing' | 'stale' | 'exhausted' | 'current';
export type QuotaReading = {
  state: QuotaState;
  kind: ReturnType<typeof getCodexWindowKind>;
  minutes: number | null;
  resetsAt: number | null;
  remaining: number | null;
};

export function isQuotaStale(updatedAt: number | null | undefined, now: number) {
  return !updatedAt || !Number.isFinite(updatedAt) || now - updatedAt >= QUOTA_MAX_AGE_MS;
}

export function nextQuotaChangeAt(source: QuotaSource | null | undefined, now: number) {
  if (!source?.lastUpdatedAt || isQuotaStale(source.lastUpdatedAt, now)) return Infinity;
  const expiry = source.lastUpdatedAt + QUOTA_MAX_AGE_MS;
  return Math.min(
    expiry,
    ...[source.quota?.primary, source.quota?.secondary]
      .map((w) => (w?.measuredAt ?? 0) + QUOTA_MAX_AGE_MS)
      .filter((at) => at > now),
    ...[source.quota?.primary?.resetsAt, source.quota?.secondary?.resetsAt].filter(
      (at): at is number => typeof at === 'number' && at > now,
    ),
  );
}

function readWindow(window: CodexQuotaWindow | null, outdated: boolean, now: number): QuotaReading {
  const duration = window?.windowDurationMins;
  const minutes = duration && duration > 0 && Number.isSafeInteger(duration) ? duration : null;
  const reset = window?.resetsAt;
  const resetsAt = reset && Number.isFinite(new Date(reset).getTime()) ? reset : null;
  const remaining = getCodexRemainingRequestPercent(window?.usedPercent);
  const state =
    remaining === null
      ? 'missing'
      : outdated ||
          (window?.measuredAt !== undefined && isQuotaStale(window.measuredAt, now)) ||
          (resetsAt !== null && resetsAt <= now)
        ? 'stale'
        : remaining === 0
          ? 'exhausted'
          : 'current';
  return {
    state,
    kind: getCodexWindowKind(minutes),
    minutes,
    resetsAt,
    remaining: state === 'stale' ? null : remaining,
  };
}

export function readCodexQuota(source: QuotaSource | null | undefined, now = Date.now()) {
  const quota = source?.quota;
  const outdated =
    quota?.stale === true ||
    (source?.session !== undefined && source.session.state !== 'ready') ||
    isQuotaStale(source?.lastUpdatedAt, now);
  const windows = [quota?.primary, quota?.secondary]
    .filter((window): window is CodexQuotaWindow => Boolean(window))
    .map((window) => readWindow(window, outdated, now))
    .sort(
      (a, b) =>
        (a.minutes ?? Infinity) - (b.minutes ?? Infinity) ||
        (a.resetsAt ?? Infinity) - (b.resetsAt ?? Infinity),
    );
  // A single reported limit is legitimate. Never invent a second window.
  if (!windows.length) windows.push(readWindow(null, outdated, now));
  const state = (['exhausted', 'stale', 'missing', 'current'] as const).find((value) =>
    windows.some((window) => window.state === value),
  )!;
  const limited = windows.some(({ remaining }) => remaining !== null && remaining <= 10);
  const availableResets =
    outdated || windows.some((reading) => reading.state === 'stale')
      ? null
      : (quota?.availableResets ?? null);
  return { windows, state, limited, availableResets };
}

export function quotaRemaining(
  source: QuotaSource | null | undefined,
  kind: 'fiveHours' | 'weekly',
  now: number,
) {
  return (
    readCodexQuota(source, now).windows.find((reading) => reading.kind === kind)?.remaining ?? null
  );
}

// Compare each measurement at its own observation time. The older sample need
// not still be fresh, but both must refer to the same unexpired window.
export function observedQuotaDrop(previous: QuotaSource | null, next: QuotaSource | null) {
  const at = next?.lastUpdatedAt;
  if (
    !previous?.lastUpdatedAt ||
    !at ||
    !Number.isSafeInteger(at) ||
    previous.lastUpdatedAt <= 0 ||
    !Number.isFinite(new Date(at).getTime()) ||
    at <= previous.lastUpdatedAt ||
    !previous.quota ||
    !next.quota ||
    previous.quota.limitId !== next.quota.limitId ||
    previous.quota.planType !== next.quota.planType
  )
    return null;
  const before = readCodexQuota(previous, previous.lastUpdatedAt).windows;
  const after = readCodexQuota(next, at).windows;
  const decreased = after.some((window) => {
    if (
      !window.minutes ||
      !window.resetsAt ||
      window.remaining === null ||
      after.filter((other) => other.minutes === window.minutes).length !== 1
    )
      return false;
    const matches = before.filter((other) => other.minutes === window.minutes);
    const prior = matches[0];
    return (
      matches.length === 1 &&
      prior.resetsAt === window.resetsAt &&
      prior.remaining !== null &&
      prior.remaining > window.remaining
    );
  });
  return decreased ? at : null;
}

const SWITCH_REMAINING_PERCENT = 5;
const CANDIDATE_RESERVE_PERCENT = 10;

// Compare the raw usage, never a value rounded for display. A sparse event
// cannot turn an unknown five-hour window into a weekly-only subscription.
export function quotaDecision(source: QuotaSource | null | undefined, now: number) {
  const q = source?.quota;
  const windows = readCodexQuota(source, now).windows;
  const five = windows.filter((w) => w.kind === 'fiveHours');
  const week = windows.filter((w) => w.kind === 'weekly');
  const single = !!q?.weeklyOnly && windows.length === 1 && week.length === 1;
  const pair = five.length === 1 && week.length === 1;
  const target = five.length === 1 ? five[0] : single ? week[0] : undefined;
  function isCritical(reading: QuotaReading | undefined) {
    if (!reading?.resetsAt || reading.remaining === null) return false;
    const raw = [q?.primary, q?.secondary].find((w) => w?.windowDurationMins === reading.minutes);
    return !!raw && raw.usedPercent >= 100 - SWITCH_REMAINING_PERCENT;
  }
  return {
    window: target?.kind ?? null,
    critical: isCritical(target),
    weeklyRisk: pair && isCritical(week[0]),
    eligible:
      (pair || single) &&
      !q?.workspaceLimitReached &&
      q?.ordinaryUsageAllowed !== false &&
      windows.every((w) => w.state === 'current' && !!w.resetsAt && w.remaining !== null) &&
      [q?.primary, q?.secondary].every(
        (w) => !w || w.usedPercent < 100 - CANDIDATE_RESERVE_PERCENT,
      ),
  };
}
