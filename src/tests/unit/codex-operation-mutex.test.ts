import { describe, expect, it, vi } from 'vitest';

import { createCodexOperationMutex } from '@/codex/codexOperationMutex';

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

function createMutex(defaultAcquireTimeoutMs = 60_000) {
  return createCodexOperationMutex({
    name: 'Test kilidi',
    timeoutErrorCode: 'TEST_LOCK_TIMEOUT',
    defaultAcquireTimeoutMs,
  });
}

describe('CodexOperationMutex', () => {
  it.each([false, true])(
    'tamamlanan sahibin geç kalan alt işi yeni sahibin kilidini atlamaz (hata: %s)',
    async (fail) => {
      const mutex = createMutex();
      const wakeChild = Promise.withResolvers<void>();
      const childEntered = Promise.withResolvers<void>();
      const releaseHolder = Promise.withResolvers<void>();
      const holderStarted = Promise.withResolvers<void>();
      const child = Promise.withResolvers<void>();
      const events: string[] = [];
      const first = mutex.run(async () => {
        void wakeChild.promise
          .then(async () => {
            childEntered.resolve();
            await mutex.run(async () => {
              events.push('late-child');
            });
          })
          .then(child.resolve, child.reject);
        if (fail) throw new Error('owner-failed');
      });
      if (fail) await expect(first).rejects.toThrow('owner-failed');
      else await first;
      const holder = mutex.run(async () => {
        events.push('holder-start');
        holderStarted.resolve();
        await releaseHolder.promise;
        events.push('holder-end');
      });
      await holderStarted.promise;
      wakeChild.resolve();
      await childEntered.promise;
      await Promise.resolve();
      const whileHeld = [...events];
      releaseHolder.resolve();
      await Promise.all([holder, child.promise]);
      expect(whileHeld).toEqual(['holder-start']);
      expect(events).toEqual(['holder-start', 'holder-end', 'late-child']);
      expect(mutex.isHeld()).toBe(false);
    },
  );
  it('kilit tutulurken gelen bağımsız çağrıyı sıraya sokar', async () => {
    const mutex = createMutex();
    const started = createDeferred();
    const release = createDeferred();
    const order: string[] = [];

    const first = mutex.run(async () => {
      order.push('first:start');
      started.resolve();
      await release.promise;
      order.push('first:end');
    });

    await started.promise;

    // Kilidi tutan işlemin async bağlamı DIŞINDAN gelen bağımsız bir çağrı.
    const second = mutex.run(async () => {
      order.push('second:start');
    });

    await Promise.resolve();
    expect(order).toEqual(['first:start']);

    release.resolve();
    await Promise.all([first, second]);
    expect(order).toEqual(['first:start', 'first:end', 'second:start']);
  });

  it('aynı akıştan gelen iç içe çağrıyı beklemeden çalıştırır', async () => {
    const mutex = createMutex();

    await expect(mutex.run(() => mutex.run(async () => 'nested'))).resolves.toBe('nested');
  });

  it('başlamış iç işi çağıran beklemese de iş bitmeden sahipliği bırakmaz', async () => {
    const mutex = createMutex();
    const childStarted = Promise.withResolvers<void>();
    const childFinished = Promise.withResolvers<void>();
    const parentReturned = Promise.withResolvers<void>();
    const events: string[] = [];
    const first = mutex.run(async () => {
      void mutex.run(async () => {
        events.push('child-start');
        childStarted.resolve();
        await childFinished.promise;
        events.push('child-end');
      });
      parentReturned.resolve();
    });
    let parentSettled = false;
    void first.then(() => {
      parentSettled = true;
    });
    await parentReturned.promise;
    await childStarted.promise;
    const next = mutex.run(async () => {
      events.push('next-owner');
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const whileChildRunning = [...events];
    const settledBeforeChild = parentSettled;
    childFinished.resolve();
    await Promise.all([first, next]);
    expect(settledBeforeChild).toBe(false);
    expect(whileChildRunning).toEqual(['child-start']);
    expect(events).toEqual(['child-start', 'child-end', 'next-owner']);
  });

  it('kilidi zamanında alamayan istek hata verir ve eylemi hiç çalıştırmaz', async () => {
    vi.useFakeTimers();
    try {
      const mutex = createMutex(1_000);
      const release = createDeferred();
      const blocked = vi.fn(async () => 'gerçekleşmemeli');

      const holder = mutex.run(async () => {
        await release.promise;
      });
      const waiting = mutex.run(blocked);
      const assertion = expect(waiting).rejects.toThrow('TEST_LOCK_TIMEOUT');

      await vi.advanceTimersByTimeAsync(1_001);
      await assertion;
      expect(blocked).not.toHaveBeenCalled();

      release.resolve();
      await holder;
    } finally {
      vi.useRealTimers();
    }
  });

  it('süresi dolan istek kuyruktan çıkar, arkasındaki istek sırasını korur', async () => {
    vi.useFakeTimers();
    try {
      const mutex = createMutex();
      const release = createDeferred();
      const order: string[] = [];

      const holder = mutex.run(async () => {
        order.push('holder');
        await release.promise;
      });
      const givingUp = mutex.run(async () => order.push('vazgeçen'), { acquireTimeoutMs: 1_000 });
      const patient = mutex.run(async () => order.push('sabırlı'), { acquireTimeoutMs: 60_000 });
      const assertion = expect(givingUp).rejects.toThrow('TEST_LOCK_TIMEOUT');

      await vi.advanceTimersByTimeAsync(1_001);
      await assertion;

      release.resolve();
      await Promise.all([holder, patient]);
      expect(order).toEqual(['holder', 'sabırlı']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('eylem hata verse de kilidi serbest bırakır', async () => {
    const mutex = createMutex();

    await expect(
      mutex.run(async () => {
        throw new Error('patladı');
      }),
    ).rejects.toThrow('patladı');

    expect(mutex.isHeld()).toBe(false);
    await expect(mutex.run(async () => 'sonraki')).resolves.toBe('sonraki');
  });
});
