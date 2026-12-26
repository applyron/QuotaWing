import { z } from 'zod';
import { normalizeRateLimitsSnapshot, normalizeQuotaSnapshot } from '../codexAdapter/quotaSnapshot';
import { quotaDecision } from '../codexQuota';
import type { CodexQuotaSnapshot } from '../types';
import type { Scope } from './tasks';

const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.int().positive().nullish(),
  windowDurationMins: z.int().positive().nullish(),
});
const limitSchema = z.object({
  rateLimitReachedType: z.string().nullish(),
  limitId: z.string().nullish(),
  limitName: z.string().nullish(),
  planType: z.string().nullish(),
  primary: windowSchema.nullish(),
  secondary: windowSchema.nullish(),
  credits: z
    .object({ hasCredits: z.boolean(), unlimited: z.boolean(), balance: z.string().nullish() })
    .nullish(),
});
const readingSchema = z.object({
  accountId: z.string().min(1),
  rateLimits: limitSchema,
  rateLimitsByLimitId: z.record(z.string(), limitSchema).nullish(),
  rateLimitResetCredits: z.object({ availableCount: z.int().nonnegative() }).nullish(),
  ordinaryUsageAllowed: z.boolean().nullish(),
});
const eventSchema = z.object({ accountId: z.string().nullish(), rateLimits: limitSchema });
export interface Measurement {
  quota: CodexQuotaSnapshot;
  quotaByLimitId: Record<string, CodexQuotaSnapshot> | null;
  lastUpdatedAt: number;
}
export type QuotaSink = (
  scope: Scope,
  reading: Measurement,
  current: () => boolean,
) => Promise<void>;

export function fullMeasurement(raw: unknown, scope: Scope, at: number): Measurement | null {
  const rateLimits = readingSchema.safeParse(raw).data;
  if (!rateLimits || rateLimits.accountId !== scope.workspace) return null;
  const { quota, quotaByLimitId } = normalizeRateLimitsSnapshot(
    { rateLimits, latestRateLimitsNotification: null, authError: null },
    scope.workspace,
    at,
  );
  if (!quota || (!quota.primary && !quota.secondary && !quota.workspaceLimitReached)) return null;
  return { quota, quotaByLimitId, lastUpdatedAt: at };
}

// A push carries no server timestamp or guaranteed account metadata. Accept
// only monotone consumption within a known period. Verify resets by reading.
function mergeQuotaEvent(previous: Measurement, scope: Scope, raw: unknown, at: number) {
  const event = eventSchema.safeParse(raw).data;
  if (
    !event ||
    at < previous.lastUpdatedAt ||
    (event.accountId && event.accountId !== scope.workspace)
  )
    return null;
  const patch = normalizeQuotaSnapshot(event.rateLimits);
  const main = previous.quota;
  // A workspace denial can arrive on a separate bucket without rolling windows.
  // Never replace the ordinary percentages with that sparse payload.
  if (
    patch?.workspaceLimitReached &&
    (!patch.planType || !main.planType || patch.planType === main.planType)
  ) {
    return main.workspaceLimitReached
      ? previous
      : {
          ...previous,
          quota: { ...main, workspaceLimitReached: true },
        };
  }
  if (
    !patch ||
    !patch.limitId ||
    patch.limitId !== main.limitId ||
    (patch.planType && patch.planType !== main.planType)
  )
    return null;
  const quota = { ...main };
  let changed = false;
  for (const next of [patch.primary, patch.secondary]) {
    if (!next) continue;
    const slots = (['primary', 'secondary'] as const).filter(
      (k) => quota[k]?.windowDurationMins === next.windowDurationMins,
    );
    if (!next.windowDurationMins || slots.length !== 1) return null;
    const slot = slots[0],
      prior = quota[slot]!;
    if (
      !next.resetsAt ||
      !prior.resetsAt ||
      prior.resetsAt <= at ||
      Math.abs(next.resetsAt - prior.resetsAt) > 1000 ||
      next.resetsAt <= at ||
      next.usedPercent < prior.usedPercent
    )
      return null;
    if (next.usedPercent === prior.usedPercent) continue;
    quota[slot] = { ...next, resetsAt: prior.resetsAt, measuredAt: at, source: 'event' };
    changed = true;
  }
  if (!changed) return previous;
  const byLimit = previous.quotaByLimitId;
  return {
    quota,
    quotaByLimitId: byLimit ? { ...byLimit, [patch.limitId]: quota } : null,
    lastUpdatedAt: at,
  };
}

export class DesktopQuota {
  private owner?: Scope;
  private sample?: Measurement;
  private fullAt = 0;
  private due = 0;
  private failures = 0;
  private epoch = 0;
  private sequence = 0;
  private writes = Promise.resolve();
  constructor(private readonly sink: QuotaSink) {}
  get revision() {
    return this.sequence;
  }
  get nextRead() {
    return this.due;
  }
  get current() {
    return this.sample;
  }
  clear() {
    this.epoch++;
    this.sequence++;
    this.owner = undefined;
    this.sample = undefined;
    this.due = this.fullAt = this.failures = 0;
  }
  failed(now: number) {
    this.due = now + Math.min(300000, 10000 * 2 ** Math.min(5, this.failures++));
  }
  private owns(scope: Scope) {
    return (
      this.owner?.account === scope.account &&
      this.owner.workspace === scope.workspace &&
      this.owner.instance === scope.instance
    );
  }
  recheckSoon(at: number) {
    if (!this.failures) this.due = Math.min(this.due, Math.max(at, this.fullAt + 10000));
  }
  read(scope: Scope, raw: unknown, at: number, revision: number) {
    if (
      this.sequence !== revision ||
      (this.owner && !this.owns(scope)) ||
      (this.sample && this.sample.lastUpdatedAt > at)
    )
      return;
    const reading = fullMeasurement(raw, scope, at);
    if (!reading) {
      this.failed(at);
      return;
    }
    const prior = this.sample?.quota;
    if (
      prior &&
      prior.limitId === reading.quota.limitId &&
      prior.planType === reading.quota.planType &&
      prior.availableResets !== undefined &&
      reading.quota.availableResets === undefined
    )
      reading.quota.availableResets = prior.availableResets;
    // An ordinary-only read does not retract a premium denial on this connection.
    const premium = reading.quotaByLimitId?.premium;
    if (
      prior?.workspaceLimitReached &&
      !premium?.credits?.hasCredits &&
      !premium?.credits?.unlimited
    )
      reading.quota.workspaceLimitReached = true;
    this.owner = scope;
    this.fullAt = at;
    this.failures = 0;
    return this.accept(scope, reading);
  }
  notify(scope: Scope, raw: unknown, at: number) {
    if (!this.sample || !this.owns(scope)) return;
    const merged = mergeQuotaEvent(this.sample, scope, raw, at);
    if (!merged) {
      this.recheckSoon(at);
      return;
    }
    if (merged === this.sample) return;
    return this.accept(scope, merged);
  }
  private accept(scope: Scope, reading: Measurement) {
    this.sample = reading;
    this.sequence++;
    const now = reading.lastUpdatedAt;
    if (!this.failures)
      this.due = Math.min(
        now + 60000,
        this.fullAt + 300000,
        ...[reading.quota.primary, reading.quota.secondary].map((w) =>
          w?.resetsAt && w.resetsAt > now ? w.resetsAt : Infinity,
        ),
      );
    const epoch = this.epoch;
    const current = () => epoch === this.epoch;
    this.writes = this.writes
      .then(async () => {
        if (current()) await this.sink(scope, reading, current);
      })
      .catch(() => {
        if (current()) this.failed(Date.now());
      });
    return quotaDecision(reading, now);
  }
  settled() {
    return this.writes;
  }
}
