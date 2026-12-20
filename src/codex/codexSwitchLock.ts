import { createCodexOperationMutex, type CodexOperationMutexOptions } from './codexOperationMutex';

export const CODEX_SWITCH_LOCK_TIMEOUT = 'CODEX_SWITCH_LOCK_TIMEOUT';

const DEFAULT_ACQUIRE_TIMEOUT_MS = 120_000;

const codexSwitchMutex = createCodexOperationMutex({
  name: 'Codex hesap geçişi',
  timeoutErrorCode: CODEX_SWITCH_LOCK_TIMEOUT,
  defaultAcquireTimeoutMs: DEFAULT_ACQUIRE_TIMEOUT_MS,
});

export function runWithCodexSwitchLock<T>(
  action: () => Promise<T>,
  options?: CodexOperationMutexOptions,
): Promise<T> {
  return codexSwitchMutex.run(action, options);
}

export function resetCodexSwitchLockForTesting(): void {
  codexSwitchMutex.resetForTesting();
}
