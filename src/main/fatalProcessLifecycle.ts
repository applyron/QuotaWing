type FatalProcessEvent = 'uncaughtException' | 'unhandledRejection';

export function createFatalProcessHandler(input: {
  logger: { error: (message: string) => void };
  runShutdownCleanup: () => void | Promise<void>;
  exit: (code: number) => void;
}): (event: FatalProcessEvent, reason: unknown) => Promise<void> {
  let fatalShutdown: Promise<void> | null = null;

  return (event, reason) => {
    if (fatalShutdown) {
      return fatalShutdown;
    }

    const reasonType = reason instanceof Error ? reason.name : typeof reason;
    input.logger.error(`Fatal process error: ${event} (${reasonType})`);
    fatalShutdown = (async () => {
      try {
        await input.runShutdownCleanup();
      } catch {
        input.logger.error('Fatal process cleanup failed');
      } finally {
        input.exit(1);
      }
    })();

    return fatalShutdown;
  };
}
