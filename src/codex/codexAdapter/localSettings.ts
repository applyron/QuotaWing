import {
  getCodexSetting,
  setCodexSetting,
  type CodexSettingOptions,
} from '../codexStore/settingsRepository';

export function getLocalCodexSetting<T>(
  key: string,
  defaultValue: T,
  options?: CodexSettingOptions,
): T {
  return getCodexSetting(key, defaultValue, options);
}

export function setLocalCodexSetting(
  key: string,
  value: unknown,
  options?: CodexSettingOptions,
): void {
  setCodexSetting(key, value, options);
}
