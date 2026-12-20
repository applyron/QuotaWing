import { linuxPlatformAdapter } from './linux';
import type { PlatformAdapter } from './types';
import { windowsPlatformAdapter } from './windows';

export function getPlatformAdapter(platform = process.platform): PlatformAdapter {
  if (platform === 'win32') return windowsPlatformAdapter;
  if (platform === 'linux') return linuxPlatformAdapter;
  throw new Error(`PLATFORM_UNSUPPORTED:${platform}`);
}

export type { PlatformAdapter, PlatformAdapterContext } from './types';
