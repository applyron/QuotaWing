import { readCodexQuota } from './codexQuota';
import type { CodexAccountRecord } from './types';

export type CodexHealthState = 'ready' | 'limited' | 'attention';

export function getCodexHealthState(
  account: CodexAccountRecord,
  now = Date.now(),
): CodexHealthState {
  if (account.snapshot?.session.state !== 'ready') {
    return 'attention';
  }

  const quota = readCodexQuota(account.snapshot, now);
  if (quota.limited) return 'limited';
  return quota.state === 'current' ? 'ready' : 'attention';
}
