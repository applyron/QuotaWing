import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { CodexMonitorUpdateEvent } from '@/codex/codexMonitorUpdateEvent';
import { CODEX_QUERY_KEYS } from '@/hooks/useCodex';
import { SERVICE_HEALTH_QUERY_KEY } from '@/hooks/useServiceHealth';

type QueryInvalidator = Pick<QueryClient, 'invalidateQueries'>;

export async function handleCodexMonitorUpdate(
  queryClient: QueryInvalidator,
  event: CodexMonitorUpdateEvent,
): Promise<void> {
  const queries = [
    queryClient.invalidateQueries({
      queryKey: CODEX_QUERY_KEYS.status,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({
      queryKey: SERVICE_HEALTH_QUERY_KEY,
      refetchType: 'active',
    }),
  ];

  if (event.outcome === 'refreshed') {
    queries.push(
      queryClient.invalidateQueries({
        queryKey: CODEX_QUERY_KEYS.codexAccounts,
        refetchType: 'active',
      }),
    );
  }

  await Promise.all(queries);
}

export function useCodexMonitorUpdates(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!window.electron?.onCodexMonitorUpdate) {
      return undefined;
    }

    return window.electron.onCodexMonitorUpdate((event) => {
      void handleCodexMonitorUpdate(queryClient, event);
    });
  }, [queryClient]);
}
