// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { handleCodexMonitorUpdate } from '@/hooks/useCodexMonitorUpdates';

function createQueryClient() {
  return {
    invalidateQueries: vi.fn().mockResolvedValue(undefined),
  };
}

describe('Codex monitor renderer updates', () => {
  it('invalidates account, status, and service health queries after a refresh', async () => {
    const queryClient = createQueryClient();

    await handleCodexMonitorUpdate(queryClient, { outcome: 'refreshed', occurredAt: 100 });

    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(3);
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['codex', 'codexAccounts'],
      refetchType: 'active',
    });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['codex', 'status'],
      refetchType: 'active',
    });
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['app', 'service-health'],
      refetchType: 'active',
    });
  });

  it.each(['failed', 'unsupported'] as const)(
    'does not touch the account cache after a %s outcome',
    async (outcome) => {
      const queryClient = createQueryClient();

      await handleCodexMonitorUpdate(queryClient, { outcome, occurredAt: 100 });

      expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(2);
      expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['codex', 'codexAccounts'] }),
      );
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ['codex', 'status'],
        refetchType: 'active',
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ['app', 'service-health'],
        refetchType: 'active',
      });
    },
  );
});
