export async function quiesceRemovalWork(dependencies: {
  closeRequestAdmission(): void;
  cancelBackgroundStartup(): void;
  stopWriters: readonly (() => Promise<void>)[];
  drainRequests(): Promise<void>;
  drainPacketLogs(): Promise<void>;
}): Promise<void> {
  dependencies.closeRequestAdmission();
  dependencies.cancelBackgroundStartup();
  const results = await Promise.allSettled([
    ...dependencies.stopWriters.map((stop) => Promise.resolve().then(stop)),
    dependencies.drainRequests(),
  ]);
  if (results.some((result) => result.status === 'rejected')) {
    throw new Error('REMOVAL_WORK_SHUTDOWN_FAILED');
  }
  await dependencies.drainPacketLogs();
}
