import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { maxFile } from './api';

function requirePath(ok: unknown): asserts ok {
  if (!ok) throw Error('Unavailable path');
}
function component(name: string) {
  requirePath(
    /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,149}$/u.test(name) &&
      !/[. ]$/.test(name) &&
      !/^(?:CON|AUX|PRN|NUL|COM\d|LPT\d)(?:\.|$)/i.test(name),
  );
  return name;
}
export async function folder(root: string, cwd?: string) {
  requirePath(
    path.isAbsolute(root) &&
      path.resolve(root) !== path.parse(root).root &&
      path.resolve(root) !== os.homedir(),
  );
  const top = await fs.realpath(root);
  requirePath(top === path.resolve(root));
  const base = cwd ?? top;
  if (cwd !== undefined) {
    const rel = path.relative(top, cwd);
    requirePath(rel && !path.isAbsolute(rel));
    rel.split(path.sep).forEach(component);
  }
  requirePath((await fs.realpath(base)) === base && (await fs.stat(base)).isDirectory());
  return base;
}
export async function createProject(root: string, name: string) {
  const cwd = path.join(await folder(root), component(name));
  await fs.mkdir(cwd, { mode: 0o700 });
  return folder(root, cwd);
}
function shareable(name: string) {
  requirePath(
    !/^(auth|credentials?|secrets?|passwords?|id_rsa|id_ed25519)([._-]|$)|\.(key|pem|pfx|p12|kdbx|env|db|sqlite\w*)$/i.test(
      name,
    ),
  );
}
export async function listFiles(root: string, cwd: string, sub: string) {
  const base = await folder(root, cwd);
  const dir = sub
    ? await folder(root, path.join(base, ...sub.split(path.sep).map(component)))
    : base;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => {
      try {
        component(e.name);
        if (e.isFile()) shareable(e.name);
        return e.isDirectory() || e.isFile();
      } catch {
        return false;
      }
    })
    .sort(
      (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
    );
}
export async function projectFile(root: string, cwd: string, relative: string) {
  const parts = relative.split(/[\\/]/).map(component);
  const name = parts.at(-1)!;
  shareable(name);
  const file = path.join(await folder(root, cwd), ...parts);
  requirePath((await fs.realpath(file)) === file && (await fs.lstat(file)).isFile());
  const fd = await fs.open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await fd.stat();
    requirePath(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= maxFile);
    if (process.platform === 'linux')
      requirePath((await fs.realpath('/proc/self/fd/' + fd.fd)) === file);
    const data = Buffer.alloc(stat.size);
    requirePath((await fd.read(data)).bytesRead === stat.size);
    return { name, data };
  } finally {
    await fd.close();
  }
}
export async function receiveFile(root: string, cwd: string, name: string, data: Buffer) {
  requirePath(data.length && data.length <= maxFile);
  const ext = path.extname(component(name)).toLowerCase();
  requirePath(
    /^\.(pdf|txt|md|csv|json|png|jpe?g|gif|webp|mp4|mov|mp3|wav|zip|xlsx|docx|pptx|log|xml|ts|tsx|js|py|cs)$/.test(
      ext,
    ),
  );
  const inbox = path.join(await folder(root, cwd), 'Telegram');
  await fs.mkdir(inbox, { mode: 0o700 }).catch((e) => {
    if (e.code !== 'EEXIST') throw e;
  });
  await folder(root, inbox);
  const dest = path.join(inbox, randomUUID().slice(0, 8) + '-' + name.slice(-140));
  await fs.writeFile(dest, data, { flag: 'wx', mode: 0o600 });
  return path.relative(cwd, dest);
}
export async function capture() {
  const { desktopCapturer, screen } = await import('electron');
  const id = String(screen.getPrimaryDisplay().id);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error('Capture unavailable')), 15000);
  });
  const displays = await Promise.race([
    timeout,
    desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1920, height: 1080 },
    }),
  ]).finally(() => clearTimeout(timer));
  const target =
    displays.find((d) => d.display_id === id) ?? (displays.length === 1 ? displays[0] : undefined);
  if (!target || target.thumbnail.isEmpty()) throw Error('Capture unavailable');
  return target.thumbnail.toPNG();
}
