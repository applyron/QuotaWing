import { writeNotices } from './notices';
import { assertReleaseTarget } from '../../scripts/lib/release-target.mts';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { DebianMaker, LinuxZipMaker, NsisMaker } from './installers';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { VitePlugin } from '@electron-forge/plugin-vite';
import type { ForgeConfig } from '@electron-forge/shared-types';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const nativeRuntimeModules = ['better-sqlite3'];
const credentialRuntimeModules = ['@napi-rs/keyring'];
const keepLanguages = new Set(['en', 'en-US', 'tr']);
const executableName = 'quotawing';

const isE2EPackageBuild = process.env.npm_lifecycle_event === 'package:e2e';
const packagerOutputDirectory = isE2EPackageBuild ? path.join('out', 'e2e') : 'out';
const fusesConfig = {
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: isE2EPackageBuild,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: !isE2EPackageBuild,
  [FuseV1Options.OnlyLoadAppFromAsar]: !isE2EPackageBuild,
};

type ForgePackagerConfig = NonNullable<ForgeConfig['packagerConfig']>;
type PackagerAfterCopyHook = NonNullable<ForgePackagerConfig['afterCopy']>[number];

function ensureDirectoryExists(directoryPath: string) {
  if (!fs.existsSync(directoryPath)) {
    fs.mkdirSync(directoryPath, { recursive: true });
  }
}

function verifyNativeRuntimeModules(buildPath: string) {
  const nodeModulesPath = path.join(buildPath, 'node_modules');
  for (const moduleName of nativeRuntimeModules) {
    const modulePath = path.join(nodeModulesPath, moduleName);
    if (!fs.existsSync(modulePath)) {
      throw new Error(
        `Missing native runtime module "${moduleName}" in packaged app. Refusing to copy the host-built module into the Electron bundle.`,
      );
    }

    console.log(`Verified packaged native runtime module: ${moduleName}`);
  }
}

function keyringBinaryModule(platform: string, arch: string) {
  if (platform !== 'linux' && platform !== 'win32')
    throw new Error(`PLATFORM_UNSUPPORTED:${platform}`);
  const suffix = platform === 'win32' ? `win32-${arch}-msvc` : `linux-${arch}-gnu`;
  return `@napi-rs/keyring-${suffix}`;
}

// npm omits the target OS keyring binary on a cross-build. Resolve it using
// the same lockfile in an isolated tree, without changing the host install.
function copyTargetKeyring(buildPath: string, platform: string, arch: string) {
  const name = keyringBinaryModule(platform, arch);
  if (platform === process.platform && arch === process.arch) {
    copyRuntimeModules(buildPath, [name]);
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-target-'));
  try {
    for (const file of ['package.json', 'package-lock.json'])
      fs.copyFileSync(file, path.join(root, file));
    const cli = process.env.npm_execpath;
    if (!cli) throw new Error('Run cross-packaging with npm run make');
    execFileSync(
      process.execPath,
      [
        cli,
        'ci',
        '--omit=dev',
        '--include=optional',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        `--os=${platform}`,
        `--cpu=${arch}`,
      ],
      { cwd: root, stdio: 'inherit' },
    );
    copyRuntimeModules(buildPath, [name], root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function copyRuntimeModules(buildPath: string, moduleNames: string[], root = process.cwd()) {
  const nodeModulesPath = path.join(buildPath, 'node_modules');
  ensureDirectoryExists(nodeModulesPath);

  for (const moduleName of moduleNames) {
    const srcPath = path.join(root, 'node_modules', moduleName);
    const destPath = path.join(nodeModulesPath, moduleName);

    if (!fs.existsSync(srcPath)) {
      throw new Error(`Runtime module not found: ${moduleName}`);
    }

    fs.rmSync(destPath, { recursive: true, force: true });
    fs.cpSync(srcPath, destPath, { recursive: true, force: true });
    console.log(`Copied runtime module: ${moduleName}`);
  }
}

function copyRuntimePackageManifest(buildPath: string) {
  const srcPath = path.join(process.cwd(), 'package.json');
  const destPath = path.join(buildPath, 'package.json');

  if (!fs.existsSync(srcPath)) {
    throw new Error(`Runtime package manifest not found: ${srcPath}`);
  }

  fs.copyFileSync(srcPath, destPath);
  console.log(`Copied runtime package manifest to ${destPath}`);
}

function pruneElectronLocales(buildPath: string) {
  const packageRoot = path.resolve(buildPath, '..', '..');
  const pakLocaleDirectories = [
    path.join(packageRoot, 'locales'),
    path.join(packageRoot, 'Resources', 'locales'),
  ];
  for (const localesDirectory of pakLocaleDirectories) {
    if (!fs.existsSync(localesDirectory)) continue;
    for (const entry of fs.readdirSync(localesDirectory, { withFileTypes: true })) {
      const localeName = path.parse(entry.name).name.replaceAll('_', '-');
      if (keepLanguages.has(localeName)) continue;
      fs.rmSync(path.join(localesDirectory, entry.name), { recursive: true, force: true });
    }
  }
}

function pruneBetterSqliteRuntimeModule(buildPath: string, platform: string, arch: string) {
  const moduleDirectory = path.join(buildPath, 'node_modules', 'better-sqlite3');
  const prebuildsDirectory = path.join(moduleDirectory, 'prebuilds');
  const expectedName = `${platform}-${arch}.node`;

  for (const requiredPath of [
    path.join(moduleDirectory, 'package.json'),
    path.join(moduleDirectory, 'LICENSE'),
    path.join(moduleDirectory, 'lib'),
    path.join(prebuildsDirectory, expectedName),
  ]) {
    if (!fs.existsSync(requiredPath)) {
      throw new Error(`Missing required better-sqlite3 runtime path: ${requiredPath}`);
    }
  }

  const retainedRootEntries = new Set(['package.json', 'LICENSE', 'lib', 'prebuilds']);
  for (const entry of fs.readdirSync(moduleDirectory, { withFileTypes: true })) {
    if (retainedRootEntries.has(entry.name)) {
      continue;
    }
    fs.rmSync(path.join(moduleDirectory, entry.name), { recursive: true, force: true });
  }

  for (const entry of fs.readdirSync(prebuildsDirectory, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === expectedName) {
      continue;
    }
    fs.rmSync(path.join(prebuildsDirectory, entry.name), { recursive: true, force: true });
  }
}

const packagerAfterCopy: PackagerAfterCopyHook[] = [
  ({ buildPath }) => {
    pruneElectronLocales(buildPath);
  },
];

const config: ForgeConfig = {
  outDir: packagerOutputDirectory,
  packagerConfig: {
    asar: isE2EPackageBuild ? false : true,
    name: 'QuotaWing',
    executableName,
    icon: 'images/icon',
    extraResource: ['src/assets', 'LICENSE'],
    afterCopy: packagerAfterCopy,
    prune: true,
  },
  // Both native dependencies ship Node-API binaries for each target.
  rebuildConfig: { onlyModules: [] },
  hooks: {
    prePackage: async (_config, platform, arch) => {
      assertReleaseTarget(platform, arch);
    },
    packageAfterCopy: async (_config, buildPath, _electronVersion, platform, arch) => {
      if (platform === 'win32') {
        const output = path.resolve(buildPath, '../desktop-launcher.exe');
        const source = path.resolve('config/forge/desktop-launcher.c');
        if (process.platform === 'win32') {
          execFileSync('cl.exe', [
            '/nologo',
            '/O2',
            '/MT',
            '/Fo:' + path.join(path.dirname(output), 'launcher.obj'),
            '/Fe:' + output,
            source,
          ]);
          fs.rmSync(path.join(path.dirname(output), 'launcher.obj'), { force: true });
        } else {
          const compiler = 'x86_64-w64-mingw32-gcc';
          execFileSync(compiler, ['-Os', '-s', '-municode', source, '-o', output]);
        }
      }
      copyRuntimePackageManifest(buildPath);
      copyRuntimeModules(buildPath, [...nativeRuntimeModules, ...credentialRuntimeModules]);
      copyTargetKeyring(buildPath, platform, arch);
      writeNotices(buildPath, keyringBinaryModule(platform, arch));
      pruneBetterSqliteRuntimeModule(buildPath, platform, arch);
    },
    packageAfterPrune: async (_config, buildPath) => {
      verifyNativeRuntimeModules(buildPath);
    },
  },
  makers: [new NsisMaker(), new LinuxZipMaker(), new DebianMaker()],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'src/main.ts',
          config: isE2EPackageBuild
            ? 'config/vite/main.e2e.config.mts'
            : 'config/vite/main.config.mts',
          target: 'main',
        },
        {
          entry: 'src/preload.ts',
          config: isE2EPackageBuild
            ? 'config/vite/preload.e2e.config.mts'
            : 'config/vite/preload.config.mts',
          target: 'preload',
        },
        {
          entry: 'src/codex/codexStore/backupWorker.ts',
          config: isE2EPackageBuild
            ? 'config/vite/main.e2e.config.mts'
            : 'config/vite/main.config.mts',
        },
        {
          entry: 'src/codex/desktop/desktopRelay.ts',
          config: isE2EPackageBuild
            ? 'config/vite/main.e2e.config.mts'
            : 'config/vite/main.config.mts',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'config/vite/renderer.config.mts',
        },
      ],
      concurrent: 2,
    }),
    ...(!isE2EPackageBuild ? [new AutoUnpackNativesPlugin({})] : []),
    new FusesPlugin({ version: FuseVersion.V1, ...fusesConfig }),
  ],
};

export default config;
