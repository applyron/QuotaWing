import { assertReleaseTarget } from './release-target.mts';
import path from 'node:path';
import fs from 'node:fs';

export function packagedApp(
  kind: 'production' | 'e2e',
  platform: string = process.platform,
  arch: string = process.arch,
) {
  assertReleaseTarget(platform, arch);
  const buildDirectory = path.resolve(
    'out',
    kind === 'e2e' ? 'e2e' : '',
    `QuotaWing-${platform}-${arch}`,
  );
  const executable = path.join(
    buildDirectory,
    platform === 'win32' ? 'quotawing.exe' : 'quotawing',
  );
  const resourcesDir = path.join(buildDirectory, 'resources');
  const asar = fs.existsSync(path.join(resourcesDir, 'app.asar'));
  const main = path.join(resourcesDir, 'app', '.vite', 'build', 'main.cjs');
  if (
    !fs.existsSync(executable) ||
    asar !== (kind === 'production') ||
    (!asar && !fs.existsSync(main))
  ) {
    throw new Error(`Missing or invalid ${kind} package: ${buildDirectory}`);
  }
  return { buildDirectory, executable, platform, resourcesDir, asar, main };
}
