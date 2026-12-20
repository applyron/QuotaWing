import { describe, expect, it, vi } from 'vitest';
import { IpcRequestLifecycle } from '@/ipc/requestLifecycle';

describe('IPC request lifecycle', () => {
  it('drains admitted requests, rejects new work and keeps status and window controls available', async () => {
    const gate = new IpcRequestLifecycle();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const work = gate.run(['codex', 'activateCodexAccount'], async () => {
      started.resolve();
      await resume.promise;
      return 'completed';
    });
    await started.promise;
    gate.closeAdmission();
    const action = vi.fn(async () => 'forbidden');
    await expect(gate.run(['config', 'update'], action)).rejects.toThrow('IPC_APPLICATION_CLOSING');
    expect(action).not.toHaveBeenCalled();
    await expect(gate.run(['removal', 'status'], async () => 'preparing')).resolves.toBe(
      'preparing',
    );
    await expect(
      gate.run(['window', 'closeWindow'], async () => undefined),
    ).resolves.toBeUndefined();
    let drained = false;
    const drain = gate.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    resume.resolve();
    await expect(work).resolves.toBe('completed');
    await drain;
    expect(drained).toBe(true);
  });

  it('drains a failing admitted request without cancelling or losing its original error', async () => {
    const gate = new IpcRequestLifecycle();
    const work = gate.run(['codex', 'refresh'], async () => {
      throw new Error('original failure');
    });
    const failure = expect(work).rejects.toThrow('original failure');
    gate.closeAdmission();
    await gate.drain();
    await failure;
  });
});
