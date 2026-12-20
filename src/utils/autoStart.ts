import { app } from 'electron';
import os from 'node:os';
import { getPlatformAdapter } from '@/platform';
import type { AppConfig } from '../types/config';
import { logger } from './logger';

function context(argv: readonly string[] = process.argv) {
  return {
    app,
    executablePath: process.execPath,
    argv,
    environment: process.env,
    homeDirectory: os.homedir(),
  };
}

export function isAutoStartLaunch(argv = process.argv): boolean {
  try {
    return getPlatformAdapter().isAutoStartLaunch(context(argv));
  } catch (error) {
    logger.error('AutoStart: Platform adapter could not inspect startup state', error);
    return false;
  }
}

export function syncAutoStart(config: AppConfig, options?: { throwOnError?: boolean }): void {
  const enabled = Boolean(config.auto_startup);
  try {
    const adapter = getPlatformAdapter();
    adapter.syncAutoStart(enabled, context());
    logger.info(`AutoStart: ${adapter.platform} integration set to ${enabled}`);
  } catch (error) {
    logger.error('AutoStart: Platform integration update failed', error);
    if (options?.throwOnError) throw error;
  }
}
