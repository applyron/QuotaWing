// @vitest-environment happy-dom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCompleteCodexLogin, mockActivateCodexAccount } = vi.hoisted(() => ({
  mockCompleteCodexLogin: vi.fn(),
  mockActivateCodexAccount: vi.fn(),
}));

vi.mock('@/actions/codex', () => ({
  getCodexActivationSnapshot: () => idleActivation,
  subscribeCodexActivation: () => () => undefined,
  resumeCodexActivation: vi.fn(),
  retryCodexActivation: vi.fn(),
  activateCodexAccount: mockActivateCodexAccount,
  completeCodexLogin: mockCompleteCodexLogin,
  deleteCodexAccount: vi.fn(),
  setCodexAccountPriority: vi.fn(),
  getCodexCurrentStatus: vi.fn(),
  listCodexAccounts: vi.fn(),
  refreshAllCodexAccounts: vi.fn(),
  refreshCodexAccount: vi.fn(),
  refreshCodexCurrentStatus: vi.fn(),
  startCodexDeviceCodeLogin: vi.fn(),
  startCodexLogin: vi.fn(),
  cancelCodexLogin: vi.fn(),
}));

const idleActivation = {
  pending: null,
  trackingUnavailable: false,
  canRetry: false,
  uncertain: false,
  result: null,
  errorCode: null,
};

function createWrapper(queryClient: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe('query hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCompleteCodexLogin.mockResolvedValue({
      status: 'completed',
      accounts: [],
    });
    mockActivateCodexAccount.mockResolvedValue({
      id: 'codex-1',
      isActive: true,
    });
  });

  it('refreshes account records after checking the current session', async () => {
    const { CODEX_QUERY_KEYS, useRefreshCodexStatus } = await import('../../hooks/useCodex');
    const { refreshCodexCurrentStatus } = await import('../../actions/codex');
    const queryClient = new QueryClient();
    const status = { fromCache: false } as Awaited<ReturnType<typeof refreshCodexCurrentStatus>>;
    vi.mocked(refreshCodexCurrentStatus).mockResolvedValue(status);
    queryClient.setQueryData(CODEX_QUERY_KEYS.codexAccounts, []);
    const { result, unmount } = renderHook(() => useRefreshCodexStatus(), {
      wrapper: createWrapper(queryClient),
    });
    await act(async () => {
      await result.current.mutateAsync();
    });
    expect(queryClient.getQueryData(CODEX_QUERY_KEYS.status)).toEqual(status);
    expect(queryClient.getQueryState(CODEX_QUERY_KEYS.codexAccounts)?.isInvalidated).toBe(true);
    unmount();
    queryClient.clear();
  });

  it('invalidates managed IDE queries without issuing explicit refetches', async () => {
    const { CODEX_QUERY_KEYS, useCompleteCodexLogin, useActivateCodexAccount } =
      await import('../../hooks/useCodex');

    for (const runCase of [
      {
        render: useCompleteCodexLogin,
        args: 'login-1',
      },
      {
        render: useActivateCodexAccount,
        args: 'codex-1',
      },
    ]) {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const invalidateSpy = vi
        .spyOn(queryClient, 'invalidateQueries')
        .mockResolvedValue(undefined as never);
      const refetchSpy = vi
        .spyOn(queryClient, 'refetchQueries')
        .mockResolvedValue(undefined as never);

      const { result, unmount } = renderHook(() => runCase.render(), {
        wrapper: createWrapper(queryClient),
      });

      await act(async () => {
        await result.current.mutateAsync(runCase.args as never);
      });

      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: CODEX_QUERY_KEYS.codexAccounts,
          refetchType: 'active',
        }),
      );
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: CODEX_QUERY_KEYS.status,
          refetchType: 'active',
        }),
      );
      expect(refetchSpy).not.toHaveBeenCalled();

      unmount();
      queryClient.clear();
    }
  });
});
