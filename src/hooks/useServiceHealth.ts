import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { checkCredentialStorage, getPlatform, getServiceHealthSummary } from '@/actions/app';
import type { ServiceHealthSummary } from '@/types/dashboard';

export const SERVICE_HEALTH_QUERY_KEY = ['app', 'service-health'] as const;

export function useServiceHealth(poll = true) {
  return useQuery({
    queryKey: SERVICE_HEALTH_QUERY_KEY,
    queryFn: getServiceHealthSummary,
    staleTime: 5_000,
    refetchInterval: poll ? 15_000 : false,
  });
}

export function useCheckCredentialStorage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: checkCredentialStorage,
    onSuccess: (summary: ServiceHealthSummary) => {
      queryClient.setQueryData(SERVICE_HEALTH_QUERY_KEY, summary);
    },
  });
}

export function usePlatform() {
  return useQuery({
    queryKey: ['app', 'platform'],
    queryFn: getPlatform,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function isCredentialStorageReady(summary: ServiceHealthSummary | undefined): boolean {
  return summary?.services.find((service) => service.id === 'security')?.state === 'ready';
}
