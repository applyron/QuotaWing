import { createCodexOperationMutex, type CodexOperationMutexOptions } from './codexOperationMutex';

export const CODEX_AUTH_OPERATION_LOCK_TIMEOUT = 'CODEX_AUTH_OPERATION_LOCK_TIMEOUT';

// Tek bir auth işlemi probe, reload ve doğrulama adımlarıyla birlikte bir
// dakikayı bulabilir; iki işlem sıraya girdiğinde de makul kalacak bir üst sınır.
const DEFAULT_ACQUIRE_TIMEOUT_MS = 120_000;

const codexAuthOperationMutex = createCodexOperationMutex({
  name: 'Codex auth işlemi',
  timeoutErrorCode: CODEX_AUTH_OPERATION_LOCK_TIMEOUT,
  defaultAcquireTimeoutMs: DEFAULT_ACQUIRE_TIMEOUT_MS,
});

export function runWithCodexAuthOperationLock<T>(
  action: () => Promise<T>,
  options?: CodexOperationMutexOptions,
): Promise<T> {
  return codexAuthOperationMutex.run(action, options);
}

export function resetCodexAuthOperationLockForTesting(): void {
  codexAuthOperationMutex.resetForTesting();
}
