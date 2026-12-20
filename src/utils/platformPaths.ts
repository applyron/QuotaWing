import fs from 'fs';

export function isWsl(): boolean {
  if (process.platform !== 'linux') {
    return false;
  }

  try {
    const version = fs.readFileSync('/proc/version', 'utf-8').toLowerCase();
    return version.includes('microsoft') && version.includes('wsl');
  } catch {
    return false;
  }
}
