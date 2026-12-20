import { version } from '../../package.json';

export const APP_DISPLAY_VERSION = `v${version}`;

export function getPlatformDisplayName(platform: string | null | undefined): string {
  switch (platform) {
    case 'win32':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return platform || 'Unknown';
  }
}
