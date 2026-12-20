import { AsyncLocalStorage } from 'async_hooks';
import { logger } from '../utils/logger';

interface MutexWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface MutexOwner {
  active: boolean;
  pending: Set<Promise<unknown>>;
}

export interface CodexOperationMutexOptions {
  acquireTimeoutMs?: number;
}

export interface CodexOperationMutex {
  run<T>(action: () => Promise<T>, options?: CodexOperationMutexOptions): Promise<T>;
  isHeld(): boolean;
  resetForTesting(): void;
}

/**
 * Codex auth ve hesap geçişi işlemlerini sıraya sokan kilit.
 *
 * İki tasarım kararı önemlidir:
 *
 * 1. Yeniden girişlilik `AsyncLocalStorage` ile, çağrı bağlamına bakarak
 *    belirlenir. Global bir sayaç kullanmak, kilit tutulurken gelen *bağımsız*
 *    bir çağrının da kuyruğu atlamasına yol açar ve karşılıklı dışlamayı sessizce
 *    ortadan kaldırır.
 *
 * 2. Zaman aşımı yalnız kilidi *edinmeye* uygulanır, kilidi tutan işleme değil.
 *    Süresi dolan istek hiç başlamadığı için yan etkisi yoktur; yarıda kalmış bir
 *    işlemi zorla kesmek ise auth dosyasını belirsiz durumda bırakabilirdi.
 *    Böylece asılı kalan bir işlem, sonraki istekleri sonsuza kadar bekletmek
 *    yerine görünür bir hataya dönüşür.
 */
export function createCodexOperationMutex(input: {
  name: string;
  timeoutErrorCode: string;
  defaultAcquireTimeoutMs: number;
}): CodexOperationMutex {
  const context = new AsyncLocalStorage<MutexOwner>();
  const waiters: MutexWaiter[] = [];
  let heldSince: number | null = null;

  const release = (): void => {
    const next = waiters.shift();
    if (!next) {
      heldSince = null;
      return;
    }
    heldSince = Date.now();
    clearTimeout(next.timer);
    next.resolve();
  };

  const acquire = (acquireTimeoutMs: number): Promise<void> => {
    if (heldSince === null) {
      heldSince = Date.now();
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const waiter: MutexWaiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          logger.warn(`${input.name} kilidi zamanında alınamadı`, {
            heldForMs: heldSince === null ? 0 : Date.now() - heldSince,
            queuedRequests: waiters.length,
            acquireTimeoutMs,
          });
          reject(new Error(input.timeoutErrorCode));
        }, acquireTimeoutMs),
      };
      waiter.timer.unref?.();
      waiters.push(waiter);
    });
  };

  return {
    async run<T>(action: () => Promise<T>, options?: CodexOperationMutexOptions): Promise<T> {
      const inherited = context.getStore();
      if (inherited?.active) {
        const operation = Promise.resolve().then(action);
        inherited.pending.add(operation);
        try {
          return await operation;
        } finally {
          inherited.pending.delete(operation);
        }
      }

      await acquire(options?.acquireTimeoutMs ?? input.defaultAcquireTimeoutMs);
      const owner: MutexOwner = { active: true, pending: new Set() };
      try {
        return await context.run(owner, action);
      } finally {
        while (owner.pending.size > 0) {
          await Promise.allSettled([...owner.pending]);
        }
        // Detached children inherit the context, but cannot reuse an expired lease.
        owner.active = false;
        release();
      }
    },
    isHeld(): boolean {
      return heldSince !== null;
    },
    resetForTesting(): void {
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
      }
      waiters.length = 0;
      heldSince = null;
      context.disable();
    },
  };
}
