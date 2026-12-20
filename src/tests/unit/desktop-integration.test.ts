import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { installLaunchers, uninstallLaunchers } from '../../codex/desktop/integration';

describe.skipIf(process.platform !== 'linux')('user launchers', () => {
  function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "wing's home "));
    const loc = {
      bin: path.join(root, 'bin'),
      menu: path.join(root, 'apps/chatgpt.desktop'),
      desktop: path.join(root, 'Masaüstü'),
      system: path.join(root, 'system.desktop'),
    };
    fs.mkdirSync(loc.bin);
    fs.mkdirSync(loc.desktop);
    const script = (name: string) => {
      const file = path.join(root, name);
      fs.writeFileSync(file, '#!/bin/sh\nprintf "%s\\n" "$0" "$CODEX_CLI_PATH" "$@"\n', {
        mode: 0o700,
      });
      return file;
    };
    const install = {
      cli: script('system-cli'),
      launcher: script('chat'),
      node: script('node'),
      desktop: 'Desktop',
      version: 'x',
    };
    const wrapper = script('codex');
    script('desktopRelay.cjs');
    const entry = '[Desktop Entry]\nType=Application\nName=ChatGPT\nExec="/usr/bin/chatgpt" %U\n';
    fs.writeFileSync(loc.system, entry);
    const cli = path.join(loc.bin, 'codex');
    fs.symlinkSync(install.cli, cli);
    const chat = path.join(loc.bin, 'chatgpt');
    const run = (file: string, args: string[], home = root) =>
      execFileSync(file, args, { env: { HOME: root, CODEX_HOME: home }, encoding: 'utf8' })
        .trimEnd()
        .split('\n');
    return {
      root,
      loc,
      cli,
      chat,
      wrapper,
      entry,
      install,
      run,
      setup: () => installLaunchers(loc, root, install, root, process.execPath),
    };
  }
  it('connects copied, renamed and linked shortcuts once and restores originals', () => {
    const { root, loc, cli, chat, wrapper, entry, install, run, setup } = fixture();
    try {
      const copy = path.join(loc.desktop, 'Yardımcı.desktop');
      const link = path.join(loc.desktop, 'ChatGPT.desktop');
      const direct = path.join(loc.desktop, 'Codex.desktop');
      fs.symlinkSync(loc.menu, link);
      fs.symlinkSync(loc.system, direct);
      fs.writeFileSync(copy, entry);
      expect(setup()).toBe(true);
      const inode = fs.statSync(cli).ino;
      expect(setup()).toBe(true);
      expect(fs.statSync(cli).ino).toBe(inode);
      expect(fs.readlinkSync(link)).toBe(loc.menu);
      for (const file of [copy, direct, link, loc.menu])
        expect(fs.readFileSync(file, 'utf8')).toContain('Exec="' + chat + '" %U');
      expect(run(chat, ['codex://one two'])).toEqual([
        install.launcher,
        wrapper,
        'codex://one two',
      ]);
      expect(run(cli, ['exec', 'one two'])).toEqual([
        install.node,
        '',
        path.join(root, 'desktopRelay.cjs'),
        install.cli,
        install.desktop,
        '--terminal',
        'exec',
        'one two',
      ]);
      expect(run(cli, ['login'])[0]).not.toBe(install.node);
      expect(run(cli, ['exec'], 'other')[0]).not.toBe(install.node);
      uninstallLaunchers(loc);
      uninstallLaunchers(loc);
      expect(fs.readlinkSync(cli)).toBe(install.cli);
      expect(fs.readlinkSync(direct)).toBe(loc.system);
      expect(fs.readFileSync(copy, 'utf8')).toBe(entry);
      expect(fs.readFileSync(loc.system, 'utf8')).toBe(entry);
      expect(fs.existsSync(loc.menu)).toBe(false);
      expect(fs.existsSync(chat)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('preserves edits when reconnecting or disabling', () => {
    const { root, loc, setup } = fixture();
    try {
      expect(setup()).toBe(true);
      fs.appendFileSync(loc.menu, '# changed\n');
      expect(setup()).toBe(false);
      uninstallLaunchers(loc);
      expect(fs.readFileSync(loc.menu, 'utf8')).toContain('# changed');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
