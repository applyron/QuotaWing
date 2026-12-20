import fs from 'fs';
import os from 'os';
import path from 'path';
import { getManagerStorageDir } from '../config/managerBrand';

export { isWsl } from './platformPaths';

export function getCodexDbPath(): string {
  return path.join(getManagerStorageDir(), 'codex.db');
}

export function getCodexAccountsFallbackPath(): string {
  return path.join(getManagerStorageDir(), 'codex-accounts.json');
}

function executableCandidates(binaryName: string): string[] {
  const pathCandidates = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .flatMap((directory) => {
      if (process.platform === 'win32') {
        return [`${binaryName}.exe`, `${binaryName}.cmd`, binaryName].map((fileName) =>
          path.join(directory, fileName),
        );
      }
      return [path.join(directory, binaryName)];
    });

  return Array.from(
    new Set([
      ...pathCandidates,
      path.join(os.homedir(), '.local', 'bin', binaryName),
      '/usr/local/bin/codex',
      '/usr/bin/codex',
    ]),
  ).filter(Boolean);
}

export function getCodexCliExecutablePath(): string {
  return (
    executableCandidates('codex').find((candidate) => {
      if (!path.isAbsolute(candidate)) return false;
      try {
        const real = fs.realpathSync.native(candidate);
        if (/[/\\](?:chatgpt|codex)[/\\]resources[/\\]/i.test(real)) return false;
        if (
          process.platform === 'linux' &&
          real === path.join(os.homedir(), '.local', 'bin', 'codex') &&
          fs.statSync(real).size < 65536 &&
          fs.readFileSync(real, 'utf8').startsWith('#!/bin/sh\n# QuotaWing launcher\n')
        )
          return false;
        fs.accessSync(real, fs.constants.X_OK);
        return fs.statSync(real).isFile();
      } catch {
        return false;
      }
    }) ?? ''
  );
}
