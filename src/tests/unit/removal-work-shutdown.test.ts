import { describe, expect, it, vi } from 'vitest';
import { quiesceRemovalWork } from '@/main/removalWorkShutdown';
import { IpcRequestLifecycle } from '@/ipc/requestLifecycle';

describe('removal work shutdown', () => {
  it('closes admission first and waits for both writers and admitted IPC before flushing packet logs', async () => {
    const gate = new IpcRequestLifecycle();
    const request = Promise.withResolvers<void>();
    const writer = Promise.withResolvers<void>();
    const admitted = gate.run(['codex', 'completeLogin'], () => request.promise);
    const logs = vi.fn(async () => undefined);
    const stop = vi.fn(() => writer.promise);
    const cancel = vi.fn();
    const shutdown = quiesceRemovalWork({
      closeRequestAdmission: () => gate.closeAdmission(),
      cancelBackgroundStartup: cancel,
      stopWriters: [stop],
      drainRequests: () => gate.drain(),
      drainPacketLogs: logs,
    });
    await expect(gate.run(['codex', 'startLogin'], async () => undefined)).rejects.toThrow(
      'IPC_APPLICATION_CLOSING',
    );
    expect(cancel).toHaveBeenCalledOnce();
    writer.resolve();
    await Promise.resolve();
    expect(logs).not.toHaveBeenCalled();
    request.resolve();
    await admitted;
    await shutdown;
    expect(stop).toHaveBeenCalledOnce();
    expect(logs).toHaveBeenCalledOnce();
  });

  it('waits for other writers even when one shutdown fails and does not proceed to log closure', async () => {
    const resume = Promise.withResolvers<void>();
    const logs = vi.fn(async () => undefined);
    const shutdown = quiesceRemovalWork({
      closeRequestAdmission: vi.fn(),
      cancelBackgroundStartup: vi.fn(),
      stopWriters: [
        async () => {
          throw new Error('failure');
        },
        () => resume.promise,
      ],
      drainRequests: async () => undefined,
      drainPacketLogs: logs,
    });
    const failure = expect(shutdown).rejects.toThrow('REMOVAL_WORK_SHUTDOWN_FAILED');
    expect(logs).not.toHaveBeenCalled();
    resume.resolve();
    await failure;
    expect(logs).not.toHaveBeenCalled();
  });
});
