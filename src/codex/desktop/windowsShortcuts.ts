import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { app, shell } from 'electron';
import type { Installation } from './linux';

const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Only plain shortcuts to the detected executable. Store originals outside
// the desktop and leave edited shortcuts untouched, including on uninstall.
export function windowsShortcuts(dir: string, install?: Installation) {
  const wrapper = path.join(dir, 'codex.exe');
  const relay = path.join(dir, 'desktopRelay.cjs');
  const programs = path.join(
    app.getPath('appData'),
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
  );
  let linked = false;
  let failed = false;
  for (const root of [
    app.getPath('desktop'),
    programs,
    path.join(programs, 'ChatGPT'),
    path.join(programs, 'Codex'),
  ]) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      if (!/\.lnk$/i.test(name)) continue;
      const file = path.join(root, name);
      const backup = path.join(dir, createHash('sha256').update(file).digest('hex') + '.lnk');
      const stamp = backup + '.hash';
      if (!install && !fs.existsSync(backup)) continue;
      try {
        if (!fs.lstatSync(file).isFile()) continue;
        if (fs.existsSync(backup)) {
          if (!fs.existsSync(stamp) || digest(file) !== fs.readFileSync(stamp, 'utf8')) {
            failed = true;
            continue;
          }
          if (!install) {
            fs.copyFileSync(backup, file);
            fs.unlinkSync(stamp);
            fs.unlinkSync(backup);
            continue;
          }
        }
        if (!install) continue;
        const source = fs.existsSync(backup) ? backup : file;
        let link;
        try {
          link = shell.readShortcutLink(source);
        } catch {
          continue;
        }
        if (link.target.toLowerCase() !== install.desktop.toLowerCase() || link.args) continue;
        const args =
          '--open-desktop ' +
          [install.desktop, install.cli, install.node, relay, wrapper]
            .map((p) => '"' + p + '"')
            .join(' ');
        if (source === backup && shell.readShortcutLink(file).args === args) {
          linked = true;
          continue;
        }
        if (source === file) fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
        try {
          if (
            !shell.writeShortcutLink(file, 'update', {
              target: wrapper,
              args,
              icon: link.icon || install.desktop,
              iconIndex: link.iconIndex || 0,
            })
          )
            throw Error('Shortcut write failed');
          fs.writeFileSync(stamp, digest(file));
          linked = true;
        } catch {
          fs.copyFileSync(backup, file);
          fs.rmSync(stamp, { force: true });
          fs.unlinkSync(backup);
          failed = true;
        }
      } catch {
        failed = true;
      }
    }
  }
  return linked && !failed;
}
