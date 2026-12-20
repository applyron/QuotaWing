import { useCallback, useEffect, useRef, useState } from 'react';
import { getRemovalStatus, prepareForRemoval } from '@/actions/removal';
import type { RemovalMode, RemovalStatus } from '@/removal/service';

export function useRemovalPreparation() {
  const [status, setStatus] = useState<RemovalStatus | null>(null);
  const [busy, setBusy] = useState(true);
  const [unknown, setUnknown] = useState(false);
  const observer = useRef<(() => Promise<void>) | null>(null);
  const requestRevision = useRef(0);
  const blocked = useRef(true);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observe = async () => {
      if (timer) clearTimeout(timer);
      const revision = requestRevision.current;
      try {
        const current = await getRemovalStatus();
        if (disposed || revision !== requestRevision.current) return;
        setStatus(current);
        setUnknown(false);
        blocked.current = current.state === 'preparing' || current.state === 'prepared';
        setBusy(blocked.current);
        if (current.state === 'preparing') timer = setTimeout(() => void observe(), 1_000);
      } catch {
        if (disposed || revision !== requestRevision.current) return;
        blocked.current = true;
        setUnknown(true);
        setBusy(true);
        timer = setTimeout(() => void observe(), 1_000);
      }
    };
    observer.current = observe;
    void observe();
    return () => {
      disposed = true;
      observer.current = null;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const prepare = useCallback(async (input: { mode: RemovalMode; confirmation?: string }) => {
    if (blocked.current) return;
    blocked.current = true;
    requestRevision.current += 1;
    setBusy(true);
    setUnknown(false);
    try {
      const current = await prepareForRemoval(input);
      if (!observer.current) return;
      setStatus(current);
      blocked.current = current.state === 'preparing' || current.state === 'prepared';
      setBusy(blocked.current);
    } catch {
      if (!observer.current) return;
      setUnknown(true);
      await observer.current();
    }
  }, []);

  return { status, busy, unknown, prepare };
}
