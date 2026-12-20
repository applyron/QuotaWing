import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import {
  activateCodexAccount,
  getCodexActivationSnapshot,
  subscribeCodexActivation,
  resumeCodexActivation,
  retryCodexActivation,
  cancelCodexLogin,
  completeCodexLogin,
  deleteCodexAccount,
  setCodexAccountPriority,
  getCodexCurrentStatus,
  listCodexAccounts,
  refreshAllCodexAccounts,
  refreshCodexAccount,
  refreshCodexCurrentStatus,
  resolveCodexAccountSwitchRecovery,
  startCodexDeviceCodeLogin,
  startCodexLogin,
} from '@/actions/codex';
import { sortCodexAccounts } from '@/codex/codexAccounts';
import type { CodexAccountActivationResult, CodexAccountRecord } from '@/codex/types';

export const CODEX_QUERY_KEYS = {
  status: ['codex', 'status'] as const,
  codexAccounts: ['codex', 'codexAccounts'] as const,
};

type CodexStatusRefetchInterval =
  | number
  | false
  | ((query: {
      state: {
        data: Awaited<ReturnType<typeof getCodexCurrentStatus>> | undefined;
      };
    }) => number | false | undefined);

export function useCodexStatus(options?: {
  enabled?: boolean;
  refresh?: boolean;
  refetchInterval?: CodexStatusRefetchInterval;
}) {
  return useQuery({
    queryKey: CODEX_QUERY_KEYS.status,
    queryFn: () =>
      getCodexCurrentStatus({
        refresh: options?.refresh,
      }),
    enabled: options?.enabled ?? true,
    staleTime: 60_000,
    refetchInterval: options?.refetchInterval,
    refetchOnWindowFocus: false,
  });
}

export function useRefreshCodexStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: refreshCodexCurrentStatus,
    onSuccess: (status) => {
      queryClient.setQueryData(CODEX_QUERY_KEYS.status, status);
      return queryClient.invalidateQueries({ queryKey: CODEX_QUERY_KEYS.codexAccounts });
    },
  });
}

export function useCodexAccounts() {
  return useQuery({
    queryKey: CODEX_QUERY_KEYS.codexAccounts,
    queryFn: listCodexAccounts,
    select: sortCodexAccounts,
    staleTime: 15_000,
  });
}

function updateCodexAccountInCache(
  previous: CodexAccountRecord[] | undefined,
  next: CodexAccountRecord,
): CodexAccountRecord[] {
  const existing = previous ?? [];
  const withoutCurrent = existing.filter((account) => account.id !== next.id);
  const normalized = next.isActive
    ? withoutCurrent.map((account) => ({ ...account, isActive: false }))
    : withoutCurrent;

  return sortCodexAccounts([...normalized, next]);
}

export function useStartCodexLogin() {
  return useMutation({
    mutationFn: startCodexLogin,
  });
}

export function useStartCodexDeviceCodeLogin() {
  return useMutation({
    mutationFn: startCodexDeviceCodeLogin,
  });
}

export function useCompleteCodexLogin() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: completeCodexLogin,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: CODEX_QUERY_KEYS.codexAccounts,
          refetchType: 'active',
        }),
        queryClient.invalidateQueries({
          queryKey: CODEX_QUERY_KEYS.status,
          refetchType: 'active',
        }),
      ]);
    },
  });
}

export function useCancelCodexLogin() {
  return useMutation({
    mutationFn: cancelCodexLogin,
  });
}

export function useRefreshCodexAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: refreshCodexAccount,
    onSuccess: (account) => {
      queryClient.setQueryData<CodexAccountRecord[]>(CODEX_QUERY_KEYS.codexAccounts, (previous) =>
        updateCodexAccountInCache(previous, account),
      );
    },
  });
}

export function useRefreshAllCodexAccounts() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: refreshAllCodexAccounts,
    onSuccess: (accounts) => {
      queryClient.setQueryData(CODEX_QUERY_KEYS.codexAccounts, sortCodexAccounts(accounts));
      queryClient.invalidateQueries({ queryKey: CODEX_QUERY_KEYS.status });
    },
  });
}

const activationInvalidations = new WeakMap<QueryClient, CodexAccountActivationResult>();

async function invalidateActivation(
  queryClient: QueryClient,
  result: CodexAccountActivationResult,
) {
  if (activationInvalidations.get(queryClient) === result) return;
  activationInvalidations.set(queryClient, result);
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: CODEX_QUERY_KEYS.codexAccounts,
      refetchType: 'active',
    }),
    queryClient.invalidateQueries({ queryKey: CODEX_QUERY_KEYS.status, refetchType: 'active' }),
  ]);
}

export function useActivateCodexAccount() {
  const queryClient = useQueryClient();
  const activation = useSyncExternalStore(subscribeCodexActivation, getCodexActivationSnapshot);

  const mutation = useMutation({
    mutationFn: activateCodexAccount,
    retry: false,
    onSuccess: (result) => invalidateActivation(queryClient, result),
  });

  useEffect(() => {
    if (!getCodexActivationSnapshot().pending) return;
    const resume = resumeCodexActivation();
    void resume
      .then((result) => invalidateActivation(queryClient, result))
      .catch(() => {
        void queryClient.invalidateQueries({ queryKey: CODEX_QUERY_KEYS.status });
      });
  }, [activation.pending?.transactionId, queryClient]);

  return {
    ...mutation,
    activation,
    retryPending: () => {
      void retryCodexActivation().catch(() => undefined);
    },
    isPending: mutation.isPending || Boolean(activation.pending),
    variables: activation.pending?.accountId ?? mutation.variables,
  };
}

export function useResolveCodexAccountSwitchRecovery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: resolveCodexAccountSwitchRecovery,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: CODEX_QUERY_KEYS.codexAccounts,
          refetchType: 'active',
        }),
        queryClient.invalidateQueries({
          queryKey: CODEX_QUERY_KEYS.status,
          refetchType: 'active',
        }),
      ]);
    },
  });
}

export function useSetCodexAccountPriority() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: setCodexAccountPriority,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: CODEX_QUERY_KEYS.codexAccounts }),
  });
}

export function useDeleteCodexAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: deleteCodexAccount,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: CODEX_QUERY_KEYS.codexAccounts,
          refetchType: 'active',
        }),
        queryClient.invalidateQueries({
          queryKey: CODEX_QUERY_KEYS.status,
          refetchType: 'active',
        }),
      ]);
    },
  });
}
