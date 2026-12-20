import { quotaDecision, readCodexQuota } from './codexQuota';
import type { CodexAccountRecord } from './types';

function candidate(account: CodexAccountRecord, now: number) {
  const snapshot = account.snapshot;
  if (account.isActive || snapshot?.session.state !== 'ready') return null;
  if (!quotaDecision(snapshot, now).eligible) return null;
  const { windows } = readCodexQuota(snapshot, now);
  const remaining = windows.map((w) => w.remaining!);
  const minimum = Math.min(...remaining);
  return {
    account,
    priority: account.priority ?? 0,
    minimum,
    maximum: Math.max(...remaining),
    reset: Math.max(...windows.filter((w) => w.remaining === minimum).map((w) => w.resetsAt!)),
    usedAt: account.lastQuotaDropAt ?? null,
  };
}

type Candidate = NonNullable<ReturnType<typeof candidate>>;

function compareQuota(a: Candidate, b: Candidate) {
  return (
    b.priority - a.priority || b.minimum - a.minimum || b.maximum - a.maximum || a.reset - b.reset
  );
}

export function rankSwitchCandidates(accounts: CodexAccountRecord[], now: number) {
  const ranked = accounts
    .map((account) => candidate(account, now))
    .filter((item) => item !== null)
    .sort(compareQuota);
  // If anyone in a tie has unknown usage, break the whole tie by stable ID.
  // Pairwise fallback would make the sort depend on input order.
  for (let start = 0; start < ranked.length;) {
    let end = start + 1;
    while (end < ranked.length && compareQuota(ranked[start], ranked[end]) === 0) end++;
    if (end - start > 1) {
      const group = ranked.slice(start, end);
      const known = group.every((item) => item.usedAt !== null);
      group.sort(
        (a, b) => (known ? a.usedAt! - b.usedAt! : 0) || a.account.id.localeCompare(b.account.id),
      );
      ranked.splice(start, group.length, ...group);
    }
    start = end;
  }
  return ranked;
}

function recommendationReason(best: Candidate, ranked: Candidate[]) {
  const next = ranked[1];
  if (!next) return 'only';
  if (best.priority !== next.priority) return 'priority';
  if (best.minimum !== next.minimum || best.maximum !== next.maximum) return 'quota';
  if (best.reset !== next.reset) return 'reset';
  if (
    best.usedAt === next.usedAt ||
    ranked.some((item) => compareQuota(best, item) === 0 && item.usedAt === null)
  )
    return 'tie';
  return 'usage';
}

export function recommendSwitch(accounts: CodexAccountRecord[], now: number) {
  const ranked = rankSwitchCandidates(accounts, now);
  const best = ranked[0];
  if (!best) return null;
  return {
    account: best.account,
    minimum: best.minimum,
    reason: recommendationReason(best, ranked),
  } as const;
}
