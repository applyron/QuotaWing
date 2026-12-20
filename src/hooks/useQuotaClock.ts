import { useEffect, useState } from 'react';
import { nextQuotaChangeAt, type QuotaSource } from '@/codex/codexQuota';

// Advance the display at the first expiry, even when no network update arrives.
export function useQuotaClock(sources: Array<QuotaSource | null | undefined>) {
  const [now, setNow] = useState(() => Date.now());
  const next = sources.reduce(
    (at, source) => Math.min(at, nextQuotaChangeAt(source, now)),
    Infinity,
  );
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timeout = Number.isFinite(next)
      ? window.setTimeout(tick, Math.max(1, next - Date.now()))
      : undefined;
    window.addEventListener('focus', tick);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener('focus', tick);
    };
  }, [next]);
  return now;
}
