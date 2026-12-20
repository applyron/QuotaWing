import { AUTO_START_ARGUMENT, smokeCredentialStore } from './shared';
import type { PlatformAdapter } from './types';

export const windowsPlatformAdapter: PlatformAdapter = {
  platform: 'win32',
  credentialStore: 'credential-manager',
  traySupported: true,
  isAutoStartLaunch: (context) => context.app.getLoginItemSettings().wasOpenedAtLogin,
  syncAutoStart: (enabled, context) =>
    context.app.setLoginItemSettings({
      openAtLogin: enabled,
      path: context.executablePath,
      args: enabled ? [AUTO_START_ARGUMENT] : [],
    }),
  smokeCredentialStore,
};
