import { assertReleaseTarget } from '../../scripts/lib/release-target.mts';
import { MakerBase, type MakerOptions } from '@electron-forge/maker-base';
import type { ForgePlatform } from '@electron-forge/shared-types';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function releaseInput({ dir, targetPlatform, targetArch, packageJSON }: MakerOptions) {
  const version: unknown = packageJSON.version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version))
    throw new Error('Invalid release version');
  assertReleaseTarget(targetPlatform, targetArch);
  if (!fs.statSync(path.join(dir, 'resources', 'app.asar')).isFile())
    throw new Error('Production ASAR required');
  return { version, arch: targetArch };
}

export class LinuxZipMaker extends MakerBase<Record<string, never>> {
  name = 'linux-zip';
  defaultPlatforms: ForgePlatform[] = ['linux'];
  requiredExternalBinaries = ['bsdtar'];
  isSupportedOnCurrentPlatform() {
    return process.platform === 'linux';
  }

  async make(options: MakerOptions) {
    const { version, arch } = releaseInput(options);
    const destination = path.resolve(options.makeDir, 'zip', 'linux', arch);
    const output = path.join(destination, `QuotaWing-linux-${arch}-${version}.zip`);
    fs.mkdirSync(destination, { recursive: true });
    execFileSync('bsdtar', ['--format=zip', '-cf', output, '-C', options.dir, '.'], {
      stdio: 'inherit',
    });
    return [output];
  }
}

export class DebianMaker extends MakerBase<Record<string, never>> {
  name = 'dpkg-deb';
  defaultPlatforms: ForgePlatform[] = ['linux'];
  requiredExternalBinaries = ['dpkg-deb'];
  isSupportedOnCurrentPlatform() {
    return process.platform === 'linux';
  }

  async make(options: MakerOptions) {
    const { version, arch } = releaseInput(options);
    const architecture = 'amd64';
    const destination = path.resolve(options.makeDir, 'deb', arch);
    const output = path.join(destination, `quotawing_${version}_${architecture}.deb`);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-deb-'));
    try {
      const app = path.join(root, 'opt/quotawing');
      fs.cpSync(options.dir, app, { recursive: true, verbatimSymlinks: true });
      fs.chmodSync(root, 0o755);
      fs.chmodSync(app, 0o755);
      fs.chmodSync(path.join(app, 'quotawing'), 0o755);
      fs.chmodSync(path.join(app, 'chrome-sandbox'), 0o4755);
      for (const dir of [
        'DEBIAN',
        'usr/bin',
        'usr/share/applications',
        'usr/share/icons/hicolor/1024x1024/apps',
      ]) {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
      }
      fs.symlinkSync('/opt/quotawing/quotawing', path.join(root, 'usr/bin/quotawing'));
      fs.copyFileSync(
        'images/icon.png',
        path.join(root, 'usr/share/icons/hicolor/1024x1024/apps/quotawing.png'),
      );
      fs.writeFileSync(
        path.join(root, 'DEBIAN/control'),
        `Package: quotawing
Version: ${version}
Architecture: ${architecture}
Maintainer: Applyron
Section: utils
Priority: optional
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libxss1, libxtst6, libgbm1, libsecret-1-0, libnotify4, libdrm2, libxkbcommon0, libx11-xcb1, libatk-bridge2.0-0 | libatk-bridge2.0-0t64, libxshmfence1
Recommends: libayatana-appindicator3-1 | libappindicator3-1
Description: Local desktop manager for Codex accounts
`,
      );
      fs.writeFileSync(
        path.join(root, 'usr/share/applications/org.quotawing.QuotaWing.desktop'),
        `[Desktop Entry]
Type=Application
Name=QuotaWing
Exec=/opt/quotawing/quotawing
Icon=quotawing
Terminal=false
Categories=Utility;
`,
      );
      fs.mkdirSync(destination, { recursive: true });
      execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '-z3', '--build', root, output], {
        stdio: 'inherit',
      });
      return [output];
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
}

export class NsisMaker extends MakerBase<Record<string, never>> {
  name = 'nsis';
  defaultPlatforms: ForgePlatform[] = ['win32'];
  requiredExternalBinaries = ['makensis'];
  isSupportedOnCurrentPlatform() {
    return ['win32', 'linux'].includes(process.platform);
  }

  async make(options: MakerOptions) {
    const { version, arch } = releaseInput(options);
    const destination = path.resolve(options.makeDir, 'nsis', arch);
    const output = path.join(destination, `QuotaWing-${version}-${arch}-Setup.exe`);
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-nsis-'));
    try {
      // Only remove files shipped by this installer. Leave unknown files and user data intact.
      const files: string[] = [];
      const folders: string[] = [];
      for (const relative of fs.readdirSync(options.dir, { recursive: true, encoding: 'utf8' })) {
        if (/["$\r\n]/u.test(relative)) throw new Error('Unexpected Windows package path');
        const info = fs.lstatSync(path.join(options.dir, relative));
        if (!info.isDirectory() && !info.isFile())
          throw new Error('Unexpected Windows package entry');
        const name = relative.split(path.sep).join('\\');
        if (info.isDirectory()) folders.push(name);
        else files.push(name);
      }
      if (!files.includes('quotawing.exe')) throw new Error('Windows executable missing');
      const manifest = path.join(staging, 'uninstall.nsh');
      fs.writeFileSync(
        manifest,
        [
          ...files.map((file) => `Delete "$INSTDIR\\${file}"`),
          ...folders.sort((a, b) => b.length - a.length).map((dir) => `RMDir "$INSTDIR\\${dir}"`),
        ].join('\n') + '\n',
      );
      fs.mkdirSync(destination, { recursive: true });
      const flag = process.platform === 'win32' ? '/' : '-';
      const defines = {
        VERSION: version,
        SOURCE: path.resolve(options.dir),
        OUTPUT: output,
        ICON: path.resolve('images/icon.ico'),
        MANIFEST: manifest,
      };
      execFileSync(
        'makensis',
        [
          flag + 'V2',
          ...Object.entries(defines).map(([key, value]) => flag + 'D' + key + '=' + value),
          path.resolve('config/forge/windows.nsi'),
        ],
        { stdio: 'inherit' },
      );
      return [output];
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}
