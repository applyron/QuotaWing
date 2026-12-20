import { sharedDesktop } from '../../codex/desktop/service';
import { AppConfig } from '../../types/config';
import { ConfigManager } from './manager';
import { syncAutoStart } from '../../utils/autoStart';
import { updateTrayMenu } from '../tray/handler';

export async function loadConfig(): Promise<AppConfig> {
  return ConfigManager.loadConfig();
}

export async function saveConfig(config: AppConfig): Promise<void> {
  const previous = ConfigManager.getCachedConfig() ?? ConfigManager.loadConfig();
  await ConfigManager.saveConfig(config);
  const savedConfig = ConfigManager.getCachedConfig() ?? ConfigManager.loadConfig();
  if (
    previous.shared_desktop !== savedConfig.shared_desktop ||
    JSON.stringify(previous.automation) !== JSON.stringify(savedConfig.automation)
  )
    sharedDesktop.automation?.configure(
      savedConfig.shared_desktop ? savedConfig.automation : undefined,
    );
  if (previous.shared_desktop !== savedConfig.shared_desktop) {
    if (
      typeof __QUOTAWING_E2E_BUILD__ !== 'undefined' &&
      !__QUOTAWING_E2E_BUILD__ &&
      (await import('electron')).app.isPackaged
    )
      sharedDesktop.configureLaunchers(savedConfig.shared_desktop === true);
    sharedDesktop.setEnabled(
      savedConfig.shared_desktop === true &&
        ['linux', 'win32'].includes(process.platform) &&
        !(typeof __QUOTAWING_E2E_BUILD__ !== 'undefined' && __QUOTAWING_E2E_BUILD__),
    );
  }
  if (previous.auto_startup !== config.auto_startup) {
    syncAutoStart(savedConfig);
  }

  if (previous.language !== savedConfig.language) {
    updateTrayMenu(savedConfig.language);
  }
}
