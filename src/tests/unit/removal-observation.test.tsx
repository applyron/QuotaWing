// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemovalStatus } from '@/removal/service';

const { status, prepare } = vi.hoisted(() => ({ status: vi.fn(), prepare: vi.fn() }));
vi.mock('@/actions/removal', () => ({ getRemovalStatus: status, prepareForRemoval: prepare }));
import { useRemovalPreparation } from '@/hooks/useRemovalPreparation';

const idle: RemovalStatus = {
  schemaVersion: 2,
  state: 'idle',
  mode: null,
  dataDeleted: false,
  credentialsDeleted: false,
  dataCleanup: 'not_started',
  restartRequired: false,
  errorCode: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  status.mockResolvedValue(idle);
});
afterEach(() => vi.useRealTimers());

describe('removal operation observation', () => {
  it('observes a timed-out request until the actual partial failure is known without resubmitting', async () => {
    const hook = renderHook(useRemovalPreparation);
    await act(async () => {
      await Promise.resolve();
    });
    prepare.mockRejectedValueOnce(new Error('IPC request timed out'));
    status.mockResolvedValueOnce({
      ...idle,
      state: 'preparing',
      mode: 'delete_all',
      restartRequired: true,
    });
    status.mockResolvedValueOnce({
      ...idle,
      state: 'failed',
      mode: 'delete_all',
      restartRequired: true,
      credentialsDeleted: true,
      dataCleanup: 'partial',
      errorCode: 'cleanup_failed',
    });
    await act(async () => {
      await hook.result.current.prepare({ mode: 'delete_all', confirmation: 'DELETE ALL DATA' });
    });
    expect(hook.result.current.busy).toBe(true);
    expect(hook.result.current.status?.state).toBe('preparing');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(hook.result.current.status).toMatchObject({
      state: 'failed',
      credentialsDeleted: true,
      dataCleanup: 'partial',
    });
    expect(hook.result.current.busy).toBe(false);
    expect(prepare).toHaveBeenCalledOnce();
    hook.unmount();
  });

  it('keeps an unavailable outcome unknown and blocks new work while querying only status', async () => {
    status.mockRejectedValue(new Error('disconnected'));
    const hook = renderHook(useRemovalPreparation);
    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.result.current.unknown).toBe(true);
    expect(hook.result.current.busy).toBe(true);
    expect(hook.result.current.status).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(prepare).not.toHaveBeenCalled();
    const calls = status.mock.calls.length;
    hook.unmount();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(status).toHaveBeenCalledTimes(calls);
  });

  it('observes an already-running operation when the view is mounted again', async () => {
    status.mockResolvedValue({
      ...idle,
      state: 'preparing',
      mode: 'delete_all',
      restartRequired: true,
    });
    const hook = renderHook(useRemovalPreparation);
    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.result.current.busy).toBe(true);
    expect(hook.result.current.status?.mode).toBe('delete_all');
    expect(prepare).not.toHaveBeenCalled();
    hook.unmount();
  });
});
