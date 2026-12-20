import { describe, expect, it, vi } from 'vitest';
import { createFatalProcessHandler } from '@/main/fatalProcessLifecycle';

describe('fatal process lifecycle', () => {
  it('runs checkpointed cleanup once and exits with code one', async () => {
    let resolveCleanup!: () => void;
    const runShutdownCleanup = vi.fn(
      () => new Promise<void>((resolve) => (resolveCleanup = resolve)),
    );
    const exit = vi.fn();
    const logger = { error: vi.fn() };
    const handleFatalProcessError = createFatalProcessHandler({
      runShutdownCleanup,
      exit,
      logger,
    });

    const first = handleFatalProcessError('uncaughtException', new Error('secret-bearing detail'));
    const second = handleFatalProcessError('unhandledRejection', 'another detail');

    expect(runShutdownCleanup).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith('Fatal process error: uncaughtException (Error)');
    expect(logger.error).not.toHaveBeenCalledWith(expect.stringContaining('secret-bearing detail'));

    resolveCleanup();
    await Promise.all([first, second]);

    expect(exit).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
