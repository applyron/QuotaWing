import fs from 'node:fs';
import path from 'node:path';
import { MANAGER_PRODUCT_SLUG } from '@/config/managerBrand';
import { AUTO_START_ARGUMENT, smokeCredentialStore } from './shared';
import type { PlatformAdapter } from './types';

function autoStartPath(homeDirectory: string): string {
  return path.join(homeDirectory, '.config', 'autostart', `${MANAGER_PRODUCT_SLUG}.desktop`);
}

export const linuxPlatformAdapter: PlatformAdapter = {
  platform: 'linux',
  credentialStore: 'secret-service',
  traySupported: true,
  isAutoStartLaunch: (context) => context.argv.includes(AUTO_START_ARGUMENT),
  syncAutoStart: (enabled, context) => {
    const target = autoStartPath(context.homeDirectory);
    if (!enabled) {
      fs.rmSync(target, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const executable = context.executablePath.replaceAll('"', '\\"');
    fs.writeFileSync(
      target,
      [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${context.app.getName()}`,
        `Exec="${executable}" ${AUTO_START_ARGUMENT}`,
        'X-GNOME-Autostart-enabled=true',
        'Hidden=false',
        'NoDisplay=false',
        '',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o600 },
    );
  },
  smokeCredentialStore,
};
