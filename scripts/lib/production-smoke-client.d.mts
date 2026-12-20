export function readStartupState(
  log: string,
  pid: number,
): {
  trayInitialized: boolean;
  backgroundServicesStarted: boolean;
  services: Array<{ id: string }>;
  cleanupRuns: number;
} | null;

export function resolveProductionLaunchArguments(input: {
  platform: string;
  env?: NodeJS.ProcessEnv;
}): string[];

export function createProductionSmokeEnvironment(input: {
  platform: NodeJS.Platform;
  baseEnvironment?: NodeJS.ProcessEnv;
  launchHome: string;
  appData: string;
}): Record<string, string>;

export function collectProductionSmokeFileDiagnostics(launchHome: string): string;

export function waitForRuntimePidsToExit(input: {
  runtimePids: number[];
  platform: NodeJS.Platform;
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  isPidRunningFn?: (pid: number, platform: NodeJS.Platform) => boolean;
}): Promise<number[]>;
