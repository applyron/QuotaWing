import { describe, expect, it, vi } from 'vitest';
import { CodexActivationController } from '@/codex/codexActivationController';
import { CodexActivationRequests } from '@/codex/codexActivationRequests';
import type { CodexAccountActivationResult, CodexActivationStatus } from '@/codex/types';

const request = { accountId: 'target', transactionId: 'tx-observed' };
const result: CodexAccountActivationResult = {
  account: {
    id: 'target',
    email: null,
    label: null,
    accountId: 'synthetic-target',
    authMode: null,
    workspace: null,
    isActive: true,
    sortOrder: 1,
    createdAt: 1,
    updatedAt: 2,
    lastRefreshedAt: null,
    snapshot: null,
  },
  transactionId: request.transactionId,
  operationStatus: 'completed',
  reasonCode: 'completed',
  appliedRuntimeId: 'global-local',
  didRestartIde: false,
  deferredUntilIdeRestart: false,
};

function renderer(saved: string | null = null) {
  let stored = saved;
  const observations: Array<ReturnType<typeof Promise.withResolvers<CodexActivationStatus>>> = [];
  const pauses: Array<ReturnType<typeof Promise.withResolvers<void>>> = [];
  const activate = vi.fn(async () => result);
  const observe = vi.fn(() => {
    const next = Promise.withResolvers<CodexActivationStatus>();
    observations.push(next);
    return next.promise;
  });
  const write = vi.fn((value: string) => {
    stored = value;
  });
  const controller = new CodexActivationController({
    activate,
    observe,
    readPending: () => stored,
    writePending: write,
    clearPending: () => {
      stored = null;
    },
    transactionId: () => request.transactionId,
    wait: () => {
      const pause = Promise.withResolvers<void>();
      pauses.push(pause);
      return pause.promise;
    },
  });
  return { controller, activate, observe, observations, pauses, write, saved: () => stored };
}

async function flush() {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

describe('activation admission and observation', () => {
  it('registers before asynchronous preflight and joins only the same target', async () => {
    const registry = new CodexActivationRequests();
    const deferred = Promise.withResolvers<CodexAccountActivationResult>();
    const start = vi.fn(() => deferred.promise);
    const first = registry.run(request, start);
    expect(registry.observe(request).state).toBe('pending');
    expect(start).not.toHaveBeenCalled();
    expect(registry.run(request, start)).toBe(first);
    await expect(registry.run({ ...request, accountId: 'other' }, start)).rejects.toThrow(
      'TRANSACTION_CONFLICT',
    );
    deferred.resolve(result);
    await expect(first).resolves.toEqual(result);
    expect(registry.observe(request)).toEqual({ ...request, state: 'completed', result });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('reports a terminal preflight failure without publishing a raw error payload', async () => {
    const registry = new CodexActivationRequests();
    await expect(
      registry.run(request, async () => {
        throw new Error('synthetic private payload');
      }),
    ).rejects.toThrow('synthetic private payload');
    expect(registry.observe(request)).toEqual({
      ...request,
      state: 'failed',
      errorCode: 'CODEX_ACTIVATION_FAILED',
    });
    expect(registry.observe({ ...request, transactionId: 'absent' }).state).toBe('unknown');
  });

  it('keeps every active request observable when settled replay entries are pruned', async () => {
    const registry = new CodexActivationRequests();
    const deferred = Promise.withResolvers<CodexAccountActivationResult>();
    const running = registry.run(request, () => deferred.promise);
    for (let index = 0; index < 130; index += 1) {
      await registry.run({ ...request, transactionId: `settled-${index}` }, async () => result);
    }
    expect(registry.observe(request).state).toBe('pending');
    expect(registry.observe({ ...request, transactionId: 'settled-0' }).state).toBe('unknown');
    deferred.resolve(result);
    await running;
  });

  it('observes after a lost reply, holds other account switches and resolves the original promise', async () => {
    const fixture = renderer();
    fixture.activate.mockRejectedValueOnce(new Error('Request timed out'));
    const pending = fixture.controller.activate('target');
    await flush();
    expect(fixture.saved()).toBe(JSON.stringify(request));
    expect(fixture.controller.getSnapshot()).toMatchObject({ pending: request, uncertain: true });
    await expect(fixture.controller.activate('other')).rejects.toThrow('IN_PROGRESS');
    expect(fixture.controller.activate('target')).toBe(pending);
    fixture.observations[0].resolve({ ...request, state: 'pending' });
    await flush();
    expect(fixture.controller.getSnapshot().pending).toEqual(request);
    fixture.pauses[0].resolve();
    await flush();
    fixture.observations[1].resolve({ ...request, state: 'completed', result });
    await expect(pending).resolves.toEqual(result);
    expect(fixture.saved()).toBeNull();
    expect(fixture.controller.getSnapshot().pending).toBeNull();
    expect(fixture.activate).toHaveBeenCalledExactlyOnceWith(request);
  });

  it('reload only observes the saved transaction and accepts a recovery-required result', async () => {
    const fixture = renderer(JSON.stringify(request));
    const pending = fixture.controller.resume();
    fixture.observations[0].resolve({
      ...request,
      state: 'completed',
      result: { ...result, operationStatus: 'recovery_required', reasonCode: 'rollback_failed' },
    });
    await expect(pending).resolves.toMatchObject({ operationStatus: 'recovery_required' });
    expect(fixture.activate).not.toHaveBeenCalled();
    expect(fixture.saved()).toBeNull();
  });

  it('unknown is not failure; only explicit retry resends the original target and ID', async () => {
    const fixture = renderer(JSON.stringify(request));
    const pending = fixture.controller.resume();
    fixture.observations[0].resolve({ ...request, state: 'unknown' });
    await flush();
    expect(fixture.controller.getSnapshot()).toMatchObject({
      pending: request,
      uncertain: true,
      canRetry: true,
    });
    expect(fixture.activate).not.toHaveBeenCalled();
    expect(fixture.controller.retry()).toBe(pending);
    await expect(pending).resolves.toEqual(result);
    expect(fixture.activate).toHaveBeenCalledExactlyOnceWith(request);
    // A late status poll cannot resurrect the completed operation.
    fixture.pauses[0].resolve();
    await flush();
    expect(fixture.observe).toHaveBeenCalledTimes(1);
    expect(fixture.controller.getSnapshot().pending).toBeNull();
  });

  it('observation failure and mismatched replies keep identity and admission locked', async () => {
    const fixture = renderer(JSON.stringify(request));
    const pending = fixture.controller.resume();
    fixture.observations[0].reject(new Error('bridge unavailable'));
    await flush();
    expect(fixture.controller.getSnapshot()).toMatchObject({
      pending: request,
      uncertain: true,
      canRetry: false,
    });
    fixture.pauses[0].resolve();
    await flush();
    fixture.observations[1].resolve({
      ...request,
      transactionId: 'wrong',
      state: 'failed',
      errorCode: 'CODEX_ACCOUNT_NOT_FOUND',
    });
    await flush();
    expect(fixture.saved()).toBe(JSON.stringify(request));
    fixture.pauses[1].resolve();
    await flush();
    fixture.observations[2].resolve({
      ...request,
      state: 'failed',
      errorCode: 'CODEX_ACCOUNT_NOT_FOUND',
    });
    await expect(pending).rejects.toThrow('CODEX_ACCOUNT_NOT_FOUND');
    expect(fixture.saved()).toBeNull();
  });

  it('never starts auth mutation when the operation cannot be persisted across reload', async () => {
    const fixture = renderer();
    fixture.write.mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    await expect(fixture.controller.activate('target')).rejects.toThrow('TRACKING_UNAVAILABLE');
    expect(fixture.activate).not.toHaveBeenCalled();
    expect(fixture.controller.getSnapshot().pending).toBeNull();
    const corrupt = renderer('{broken');
    expect(corrupt.controller.getSnapshot().trackingUnavailable).toBe(true);
    await expect(corrupt.controller.activate('target')).rejects.toThrow('TRACKING_UNAVAILABLE');
    expect(corrupt.activate).not.toHaveBeenCalled();
  });
});
