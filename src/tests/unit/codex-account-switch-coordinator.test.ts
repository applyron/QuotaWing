import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodexAccountSwitchCoordinator,
  type CodexAccountSwitchCoordinatorResult,
} from '@/codex/codexAccountSwitchCoordinator';
import { resetCodexAuthOperationLockForTesting } from '@/codex/codexAuthOperationLock';
import { resetCodexSwitchLockForTesting } from '@/codex/codexSwitchLock';
import type { ExternalCodexRuntimeState } from '@/codex/codexAdapter/processState';
import type { CodexAccountRecord, CodexPendingRuntimeApply } from '@/codex/types';

function account(id: string, active: boolean): CodexAccountRecord {
  return {
    id,
    email: `${id}@example.test`,
    label: id,
    accountId: `upstream-${id}`,
    authMode: 'chatgpt',
    workspace: null,
    isActive: active,
    sortOrder: active ? 0 : 1,
    createdAt: 1,
    updatedAt: 2,
    lastRefreshedAt: 2,
    snapshot: {
      session: {
        state: 'ready',
        accountType: 'chatgpt',
        authMode: 'chatgpt',
        email: `${id}@example.test`,
        planType: 'pro',
        requiresOpenaiAuth: false,
        serviceTier: null,
        agentMode: null,
        lastUpdatedAt: 2,
      },
      quota: {
        limitId: null,
        limitName: null,
        planType: 'pro',
        primary: { usedPercent: 20, resetsAt: 100_000, windowDurationMins: 300 },
        secondary: null,
        credits: null,
      },
      quotaByLimitId: null,
      lastUpdatedAt: 2,
    },
  };
}

function setup(
  options: {
    pending?: CodexPendingRuntimeApply | null;
    processes?: ExternalCodexRuntimeState;
    verify?: (id: string) => Promise<void>;
    persist?: () => Promise<void>;
    completed?: Map<
      string,
      { targetAccountRef: string; result: CodexAccountSwitchCoordinatorResult }
    >;
  } = {},
) {
  let accounts = [account('previous', true), account('target', false)];
  let pending = options.pending ?? null;
  const completed = options.completed ?? new Map();
  const events: string[] = [];
  const activate = vi.fn(async (id: string) => {
    events.push(`activate:${id}`);
    accounts = accounts.map((item) => ({ ...item, isActive: item.id === id }));
    return { deferredUntilIdeRestart: false };
  });
  const verify = vi.fn(async (id: string) => {
    events.push(`verify:${id}`);
    await options.verify?.(id);
  });
  const coordinator = new CodexAccountSwitchCoordinator({
    getAccount: async (id) => accounts.find((item) => item.id === id) ?? null,
    getActiveAccount: async () => accounts.find((item) => item.isActive) ?? null,
    activateAccount: activate,
    verifyActiveAccountReady: verify,
    inspectExternalProcesses: async () =>
      options.processes ?? { isBusy: false, blockers: [], inspectionFailed: false },
    readPending: async () => pending,
    writePending: async (value) => {
      pending = value;
      events.push(`pending:${value?.coordinationPhase ?? 'clear'}`);
    },
    readCompletedTransaction: async (transactionId) => completed.get(transactionId) ?? null,
    writeCompletedTransaction: async ({ transactionId, targetAccountRef, result }) => {
      await options.persist?.();
      completed.set(transactionId, { targetAccountRef, result });
    },
    now: () => 1_750_000_000_000,
  });

  return { coordinator, activate, verify, events, completed, getPending: () => pending };
}

afterEach(() => {
  resetCodexAuthOperationLockForTesting();
  resetCodexSwitchLockForTesting();
});

describe('CodexAccountSwitchCoordinator', () => {
  it('requires a fresh verification even for the locally active account', async () => {
    const { coordinator, activate, verify } = setup({
      verify: async () => {
        throw new Error('CODEX_ACTIVATION_AUTH_PROBE_FAILED');
      },
    });
    await expect(coordinator.switchFromManager('previous', 'verify-existing')).resolves.toEqual({
      code: 'verification_failed',
    });
    expect(verify).toHaveBeenCalledWith('previous');
    expect(activate).not.toHaveBeenCalled();
  });

  it.each(['CODEX_GLOBAL_AUTH_STALE_TARGET', 'CODEX_GLOBAL_AUTH_TARGET_UNUSABLE'])(
    'allows another switch after staging rejects an unchanged session (%s)',
    async (reason) => {
      const { coordinator, activate, getPending } = setup();
      activate.mockRejectedValueOnce(new Error(reason));
      await expect(coordinator.switchFromManager('target', 'blocked')).resolves.toEqual({
        code: 'verification_failed',
      });
      expect(getPending()).toBeNull();
      await expect(coordinator.switchFromManager('target', 'retry')).resolves.toEqual({
        code: 'completed',
      });
    },
  );

  it('retains pending state when the adapter throws after changing accounts', async () => {
    const { coordinator, activate, getPending } = setup();
    const apply = activate.getMockImplementation()!;
    activate.mockImplementationOnce(async (id) => {
      await apply(id);
      throw new Error('late failure');
    });
    await expect(coordinator.switchFromManager('target', 'late')).resolves.toEqual({
      code: 'state_uncertain',
    });
    expect(getPending()).toMatchObject({
      transactionId: 'late',
      coordinationPhase: 'recovery_required',
    });
    expect(coordinator.getSnapshot().state).toBe('recovery_required');
    await coordinator.switchFromManager('previous', 'next');
    expect(activate).toHaveBeenCalledOnce();
  });

  it('never treats a pending transaction as a completed replay', async () => {
    const pending: CodexPendingRuntimeApply = {
      runtimeId: 'global-local',
      recordId: 'target',
      requestedAt: 1,
      transactionId: 'unclear',
    };
    const { coordinator, activate, getPending } = setup({
      pending,
      completed: new Map([
        ['unclear', { targetAccountRef: 'target', result: { code: 'completed' } }],
      ]),
    });
    await expect(coordinator.switchFromManager('target', 'unclear')).resolves.toEqual({
      code: 'state_uncertain',
    });
    expect(getPending()).toEqual(pending);
    expect(activate).not.toHaveBeenCalled();
  });

  it('holds the auth/switch lock and pending authority until durable completion', async () => {
    const persist = Promise.withResolvers<void>();
    const storing = Promise.withResolvers<void>();
    let writes = 0;
    const fixture = setup({
      persist: async () => {
        if (writes++ === 0) {
          storing.resolve();
          await persist.promise;
        }
      },
    });
    const first = fixture.coordinator.switchFromManager('target', 'tx-store-wait');
    await storing.promise;
    expect(fixture.getPending()).toMatchObject({
      transactionId: 'tx-store-wait',
      coordinationPhase: 'verifying',
    });
    const next = fixture.coordinator.switchFromManager('previous', 'tx-next');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fixture.activate).toHaveBeenCalledTimes(1);
    persist.resolve();
    await expect(first).resolves.toEqual({ code: 'completed' });
    await expect(next).resolves.toEqual({ code: 'completed' });
    expect(fixture.getPending()).toBeNull();
  });

  it('retains pending recovery when a live verified switch cannot store its outcome', async () => {
    const fixture = setup({
      persist: async () => {
        throw new Error('CODEX_SWITCH_TRANSACTION_STORE_UNAVAILABLE');
      },
    });
    await expect(
      fixture.coordinator.switchFromManager('target', 'tx-store-failed'),
    ).rejects.toThrow('STORE_UNAVAILABLE');
    expect(fixture.getPending()).toMatchObject({ transactionId: 'tx-store-failed' });
    expect(fixture.coordinator.getSnapshot()).toMatchObject({
      state: 'recovery_required',
      reasonCode: 'state_uncertain',
    });
    await expect(
      fixture.coordinator.observeTransaction('target', 'tx-store-failed'),
    ).resolves.toEqual({ state: 'settled', result: { code: 'state_uncertain' } });
    await expect(fixture.coordinator.switchFromManager('previous', 'tx-new')).rejects.toThrow(
      'STORE_UNAVAILABLE',
    );
    expect(fixture.activate).toHaveBeenCalledTimes(1);
  });
  it('observes an in-flight operation and persisted replay without another activation', async () => {
    const probe = Promise.withResolvers<void>();
    const fixture = setup({ verify: () => probe.promise });
    const pending = fixture.coordinator.switchFromManager('target', 'tx-observe');
    await vi.waitFor(() => expect(fixture.verify).toHaveBeenCalled());
    await expect(fixture.coordinator.observeTransaction('target', 'tx-observe')).resolves.toEqual({
      state: 'pending',
    });
    probe.resolve();
    await pending;
    const restarted = setup({ completed: fixture.completed });
    await expect(restarted.coordinator.observeTransaction('target', 'tx-observe')).resolves.toEqual(
      { state: 'settled', result: { code: 'completed' } },
    );
    await expect(restarted.coordinator.observeTransaction('other', 'tx-observe')).resolves.toEqual({
      state: 'settled',
      result: { code: 'state_uncertain' },
    });
    await expect(restarted.coordinator.observeTransaction('target', 'missing')).resolves.toEqual({
      state: 'unknown',
    });
    expect(restarted.activate).not.toHaveBeenCalled();
    expect(fixture.activate).toHaveBeenCalledTimes(1);
  });
  it('yerel hesap geçişini commit, canlı doğrulama ve pending temizliğiyle tamamlar', async () => {
    const { coordinator, events, getPending } = setup();

    const result = await coordinator.switchFromManager('target', 'tx-success');

    expect(result).toEqual({ code: 'completed' });
    expect(events).toEqual([
      'pending:committing',
      'activate:target',
      'pending:verifying',
      'verify:target',
      'pending:clear',
    ]);
    expect(getPending()).toBeNull();
    expect(coordinator.getSnapshot()).toMatchObject({ state: 'completed', source: 'manager' });
  });

  it('bilinmeyen Codex sürecinde auth yazmadan fail-closed durur', async () => {
    const { coordinator, activate, getPending } = setup({
      processes: {
        isBusy: true,
        inspectionFailed: false,
        blockers: [
          {
            pid: 4242,
            ppid: null,
            startedAt: 10,
            command: 'codex app-server',
            codexHome: null,
            kind: 'global',
          },
        ],
      },
    });

    await expect(coordinator.switchFromManager('target', 'tx-busy')).resolves.toMatchObject({
      code: 'external_process',
    });
    expect(activate).not.toHaveBeenCalled();
    expect(getPending()).toBeNull();
  });

  it('hedef hesap doğrulanamazsa önceki hesabı geri yükler', async () => {
    const { coordinator, activate, getPending } = setup({
      verify: async (id) => {
        if (id === 'target') throw new Error('CODEX_ACTIVATION_AUTH_PROBE_FAILED');
      },
    });

    const result = await coordinator.switchFromManager('target', 'tx-rollback');

    expect(result.code).toBe('rolled_back');
    expect(activate.mock.calls.map(([id]) => id)).toEqual(['target', 'previous']);
    expect(getPending()).toBeNull();
  });

  it('tamamlanmış transactionı yeniden başlatma sonrasında ikinci kez uygulamaz', async () => {
    const completed = new Map<
      string,
      { targetAccountRef: string; result: CodexAccountSwitchCoordinatorResult }
    >();
    const first = setup({ completed });
    const original = await first.coordinator.switchFromManager('target', 'tx-replay');

    const restarted = setup({ completed });
    const replay = await restarted.coordinator.switchFromManager('target', 'tx-replay');

    expect(replay).toEqual(original);
    expect(restarted.activate).not.toHaveBeenCalled();
  });

  it('yarım kalmış yerel işlemi etkin hesabı doğruladıktan sonra temizler', async () => {
    const { coordinator, getPending, verify } = setup({
      pending: {
        runtimeId: 'global-local',
        recordId: 'previous',
        requestedAt: 1,
        transactionId: 'tx-pending',
        coordinationPhase: 'recovery_required',
        source: 'manager',
      },
    });

    await coordinator.initialize();
    expect(coordinator.getSnapshot().state).toBe('recovery_required');
    await expect(coordinator.resolveRecovery()).resolves.toMatchObject({ outcome: 'cleared' });
    expect(verify).toHaveBeenCalledWith('previous');
    expect(getPending()).toBeNull();
    expect(coordinator.getSnapshot().state).toBe('idle');
  });
});
