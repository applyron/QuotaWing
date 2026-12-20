import fs from 'fs';
import os from 'os';
import path from 'path';

export const MANAGER_PRODUCT_NAME = 'QuotaWing';
export const MANAGER_PRODUCT_SLUG = 'quotawing';
export const MANAGER_KEYCHAIN_SERVICE_NAME = 'QuotaWing';

const PRIMARY_MANAGER_STORAGE_DIR = '.quotawing';
const PRIMARY_MANAGER_CONFIG_DIR = process.platform === 'linux' ? 'quotawing' : 'QuotaWing';

function getPlatformSupportDir(dirName: string): string {
  const home = os.homedir();

  switch (process.platform) {
    case 'win32':
      return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), dirName);
    case 'linux':
      return path.join(home, '.config', dirName);
    default:
      return path.join(home, dirName);
  }
}

function ensureDirectory(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function getManagerStorageDir(): string {
  const storageDir = path.join(os.homedir(), PRIMARY_MANAGER_STORAGE_DIR);
  ensureDirectory(storageDir);
  return storageDir;
}

export function getManagerConfigPath(fileName: string): string {
  const configDir = getPlatformSupportDir(PRIMARY_MANAGER_CONFIG_DIR);
  ensureDirectory(configDir);
  return path.join(configDir, fileName);
}
