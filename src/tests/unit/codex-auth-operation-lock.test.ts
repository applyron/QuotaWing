import { beforeEach, describe, expect, it } from 'vitest';

import {
  resetCodexAuthOperationLockForTesting,
  runWithCodexAuthOperationLock,
} from '../../codex/codexAuthOperationLock';

function createDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

describe('CodexAuthOperationLock', () => {
  beforeEach(() => {
    resetCodexAuthOperationLockForTesting();
  });

  it('serializes concurrent QuotaWing auth operations', async () => {
    const firstStarted = createDeferred();
    const releaseFirst = createDeferred();
    const order: string[] = [];

    const first = runWithCodexAuthOperationLock(async () => {
      order.push('first:start');
      firstStarted.resolve();
      await releaseFirst.promise;
      order.push('first:end');
      return 'first';
    });

    await firstStarted.promise;

    const second = runWithCodexAuthOperationLock(async () => {
      order.push('second:start');
      order.push('second:end');
      return 'second';
    });

    expect(order).toEqual(['first:start']);

    releaseFirst.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second']);
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('allows nested auth operations from the same QuotaWing flow', async () => {
    await expect(
      runWithCodexAuthOperationLock(() =>
        runWithCodexAuthOperationLock(async () => 'nested-result'),
      ),
    ).resolves.toBe('nested-result');
  });
});
