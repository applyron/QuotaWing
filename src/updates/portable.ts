import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
async function checkFolder(root: string) {
  const stat = await lstat(root);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    root === homedir() ||
    homedir().startsWith(root + path.sep)
  )
    throw Error('Expected a user-owned application folder');
  for (const name of ['quotawing', 'resources/LICENSE', 'resources/THIRD_PARTY_NOTICES.txt']) {
    if (!(await lstat(path.join(root, name))).isFile()) throw Error('Incomplete application');
  }
  // Electron treats a direct stat of an ASAR as a virtual directory.
  const resources = await readdir(path.join(root, 'resources'), { withFileTypes: true });
  if (!resources.some((file) => file.name === 'app.asar' && file.isFile()))
    throw Error('Missing application archive');
  await access(path.join(root, 'quotawing'), constants.X_OK);
}

// Stage on the same filesystem. Keep the previous installation intact, even on success.
export async function replacePortable(
  root: string,
  archive: string,
  relaunch: () => void,
  canInstall: () => boolean,
) {
  await checkFolder(root);
  const staging = await mkdtemp(path.join(path.dirname(root), '.quotawing-stage-'));
  try {
    try {
      await run('/usr/bin/bsdtar', ['-xf', archive, '-C', staging], { timeout: 90000 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await run('/usr/bin/unzip', ['-q', archive, '-d', staging], { timeout: 90000 });
    }
    await checkFolder(staging);
    const entries = new Set(await readdir(staging));
    if ((await readdir(root)).some((name) => !entries.has(name)))
      throw Error('Not a dedicated application folder');
    if (!canInstall()) return false;
    const backup = await mkdtemp(path.join(path.dirname(root), '.quotawing-previous-'));
    const previous = path.join(backup, 'quotawing');
    await rename(root, previous);
    try {
      await rename(staging, root);
      try {
        relaunch();
      } catch (error) {
        await rename(root, staging);
        throw error;
      }
    } catch (error) {
      await rename(previous, root);
      throw error;
    }
    return true;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
