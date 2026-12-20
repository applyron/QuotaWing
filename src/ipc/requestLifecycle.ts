import { ORPCError } from '@orpc/server';

const CONTROL_PATHS = new Set([
  'removal.prepare',
  'removal.status',
  'window.closeWindow',
  'window.minimizeWindow',
  'window.maximizeWindow',
]);

export class IpcRequestLifecycle {
  private acceptingWork = true;
  private readonly active = new Set<Promise<unknown>>();

  async run<T>(path: readonly string[], action: () => T | PromiseLike<T>): Promise<T> {
    if (CONTROL_PATHS.has(path.join('.'))) return action();
    if (!this.acceptingWork) {
      throw new ORPCError('IPC_APPLICATION_CLOSING', {
        status: 503,
        message: 'IPC_APPLICATION_CLOSING',
      });
    }
    const operation = Promise.resolve().then(action);
    this.active.add(operation);
    try {
      return await operation;
    } finally {
      this.active.delete(operation);
    }
  }

  closeAdmission(): void {
    this.acceptingWork = false;
  }

  async drain(): Promise<void> {
    await Promise.allSettled([...this.active]);
  }
}

export const ipcRequestLifecycle = new IpcRequestLifecycle();
