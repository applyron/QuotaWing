import { eq } from 'drizzle-orm';
import { logger } from '../../utils/logger';
import { codexSettings } from './schema';
import {
  getCodexDbConnection,
  isCodexStorageUnavailableError,
  logCodexStorageUnavailable,
} from './storage';

export interface CodexSettingOptions {
  strict?: boolean;
}

export function getCodexSetting<T>(key: string, defaultValue: T, options?: CodexSettingOptions): T {
  try {
    const row = getCodexDbConnection()
      .orm.select({ value: codexSettings.value })
      .from(codexSettings)
      .where(eq(codexSettings.key, key))
      .get();
    return row ? (JSON.parse(row.value) as T) : defaultValue;
  } catch (error) {
    if (options?.strict) throw error;
    if (isCodexStorageUnavailableError(error)) {
      logCodexStorageUnavailable(`Codex ayarı "${key}" okunamadı`, error);
      return defaultValue;
    }
    logger.error(`Codex ayarı "${key}" okunamadı`, error);
    return defaultValue;
  }
}

export function setCodexSetting(key: string, value: unknown, options?: CodexSettingOptions): void {
  try {
    const stringValue = JSON.stringify(value);
    getCodexDbConnection()
      .orm.insert(codexSettings)
      .values({ key, value: stringValue })
      .onConflictDoUpdate({
        target: codexSettings.key,
        set: { value: stringValue },
      })
      .run();
  } catch (error) {
    if (options?.strict) throw error;
    if (isCodexStorageUnavailableError(error)) {
      logCodexStorageUnavailable(`Codex ayarı "${key}" yazılamadı`, error);
      return;
    }
    logger.error(`Codex ayarı "${key}" yazılamadı`, error);
  }
}
