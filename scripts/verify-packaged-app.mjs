import { assertReleaseTarget } from './lib/release-target.mts';
import { getCurrentFuseWire, FuseV1Options, FuseState } from '@electron/fuses';
import fs from 'node:fs';
import path from 'node:path';
import { extractFile, listPackage, statFile } from '@electron/asar';
import { packagedApp } from './lib/packaged-app.mts';
import { verifyPackageLocales } from './lib/package-locales.mjs';
import { writeVerificationReport } from './lib/verification-report.mjs';
import {
  createArchiveLookupPath,
  normalizeArchiveListEntry,
} from './lib/package-archive-paths.mjs';

const [, , expectedPlatform = process.platform, expectedArch = process.arch, packageKind = 'e2e'] =
  process.argv;
assertReleaseTarget(expectedPlatform, expectedArch);
const keyringBinaryModule =
  expectedPlatform === 'win32'
    ? `@napi-rs/keyring-win32-${expectedArch}-msvc`
    : `@napi-rs/keyring-linux-${expectedArch}-gnu`;
const nativeRuntimeModules = ['better-sqlite3', keyringBinaryModule];
const archiveLookupPath = (...segments) => createArchiveLookupPath(segments);

if (!new Set(['e2e', 'production']).has(packageKind)) {
  console.error('Kullanım: npm run verify:packaged -- <linux|win32> x64 [e2e|production]');
  process.exit(1);
}

const repositoryRoot = process.cwd();
const sourcePackage = JSON.parse(
  fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'),
);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function collectFiles(directory, predicate) {
  const matches = [];
  const pending = [directory];

  while (pending.length > 0) {
    const currentDirectory = pending.pop();
    if (!currentDirectory || !fs.existsSync(currentDirectory)) {
      continue;
    }

    for (const entry of fs.readdirSync(currentDirectory, { withFileTypes: true })) {
      const entryPath = path.join(currentDirectory, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
      } else if (entry.isFile() && predicate(entryPath)) {
        matches.push(entryPath);
      }
    }
  }

  return matches;
}

function recursiveFileSize(directory) {
  return collectFiles(directory, () => true).reduce(
    (total, filePath) => total + fs.statSync(filePath).size,
    0,
  );
}

function collectPackageLocaleFiles() {
  const pakLocaleDirectories = [
    path.join(path.dirname(appInfo.executable), 'locales'),
    path.join(appInfo.resourcesDir, 'locales'),
  ];
  for (const directory of pakLocaleDirectories) {
    if (!fs.existsSync(directory)) continue;
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    assert(
      entries.every((entry) => entry.isFile()),
      `Locale dizini yalnız dosya içermeli: ${entries
        .filter((entry) => !entry.isFile())
        .map((entry) => entry.name)
        .join(', ')}`,
    );
    return entries.map((entry) => ({
      name: entry.name,
      sizeBytes: fs.statSync(path.join(directory, entry.name)).size,
    }));
  }

  throw new Error(`Locale dizini bulunamadı: ${buildDirectory}`);
}

function assertBinaryArchitecture(binaryPath) {
  const fd = fs.openSync(binaryPath, 'r');
  try {
    const header = Buffer.alloc(64);
    assert(fs.readSync(fd, header) === header.length, binaryPath);
    if (expectedPlatform === 'linux') {
      assert(
        header.readUInt32BE(0) === 0x7f454c46 && header[4] === 2 && header[5] === 1,
        `ELF64 required: ${binaryPath}`,
      );
      assert(header.readUInt16LE(18) === 62, `ELF architecture mismatch: ${binaryPath}`);
    } else {
      const pe = Buffer.alloc(6);
      assert(
        header.readUInt16LE(0) === 0x5a4d &&
          fs.readSync(fd, pe, 0, 6, header.readUInt32LE(60)) === 6 &&
          pe.readUInt32LE(0) === 0x4550,
        `PE required: ${binaryPath}`,
      );
      assert(pe.readUInt16LE(4) === 0x8664, `PE architecture mismatch: ${binaryPath}`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

const appInfo = packagedApp(packageKind, expectedPlatform, expectedArch);
const { buildDirectory } = appInfo;
for (const file of ['LICENSE', 'LICENSES.chromium.html'])
  assert(fs.statSync(path.join(buildDirectory, file)).size > 0, 'Missing Electron notice: ' + file);
for (const file of ['LICENSE', 'assets/fonts/OFL.txt', 'assets/fonts/Manrope-OFL.txt']) {
  const source = file === 'LICENSE' ? file : path.join('src', file);
  assert(
    fs.readFileSync(path.join(appInfo.resourcesDir, file)).equals(fs.readFileSync(source)),
    'License mismatch: ' + file,
  );
}
const notices = fs.readFileSync(path.join(appInfo.resourcesDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
for (const name of [keyringBinaryModule, 'react', 'lucide-react', 'drizzle-orm', 'tailwindcss'])
  assert(notices.includes(name + '@'), 'Missing third-party notice: ' + name);
const fuses = await getCurrentFuseWire(appInfo.executable);
for (const [fuse, enabled] of [
  [FuseV1Options.RunAsNode, false],
  [FuseV1Options.EnableCookieEncryption, true],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, false],
  [FuseV1Options.EnableNodeCliInspectArguments, packageKind === 'e2e'],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, packageKind === 'production'],
  [FuseV1Options.OnlyLoadAppFromAsar, packageKind === 'production'],
])
  assert(
    fuses[fuse] === (enabled ? FuseState.ENABLE : FuseState.DISABLE),
    `Unexpected fuse: ${FuseV1Options[fuse]}`,
  );
const asarPath = appInfo.asar ? path.join(appInfo.resourcesDir, 'app.asar') : null;
const executableStat = fs.statSync(appInfo.executable);
assert(
  executableStat.isFile(),
  `Uygulama çalıştırılabilir dosyası geçersiz: ${appInfo.executable}`,
);
if (expectedPlatform !== 'win32') {
  assert(
    (executableStat.mode & 0o111) !== 0,
    `Uygulama dosyası çalıştırma iznine sahip değil: ${appInfo.executable}`,
  );
}
assertBinaryArchitecture(appInfo.executable);

if (packageKind === 'production' && expectedPlatform === 'win32') {
  for (const runtimeFile of [
    'dxcompiler.dll',
    'd3dcompiler_47.dll',
    'ffmpeg.dll',
    'electron_wer.dll',
  ]) {
    assert(
      fs.existsSync(path.join(path.dirname(appInfo.executable), runtimeFile)),
      `Windows Chromium runtime dosyası eksik: ${runtimeFile}`,
    );
  }
}

const runtimeRoot = asarPath ?? path.dirname(path.dirname(path.dirname(appInfo.main)));
const runtimePackage = asarPath
  ? JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'))
  : JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'package.json'), 'utf8'));
assert(runtimePackage.name === sourcePackage.name, 'Paket adı kaynak manifest ile eşleşmiyor.');
assert(
  runtimePackage.version === sourcePackage.version,
  'Paket sürümü kaynak manifest ile eşleşmiyor.',
);
assert(
  runtimePackage.main === sourcePackage.main,
  'Paket main girişi kaynak manifest ile eşleşmiyor.',
);

if (expectedPlatform === 'win32') {
  assert(
    fs.statSync(path.join(buildDirectory, 'resources', 'desktop-launcher.exe')).size > 0,
    'Windows masaüstü başlatıcısı eksik.',
  );
}
if (asarPath) {
  assert(
    extractFile(asarPath, archiveLookupPath('.vite', 'build', 'main.cjs')).length > 0,
    'Ana süreç girişi eksik.',
  );
  assert(
    extractFile(asarPath, archiveLookupPath('.vite', 'build', 'desktopRelay.cjs')).length > 0,
    'Masaüstü bağlantı bileşeni eksik.',
  );
  assert(
    extractFile(asarPath, archiveLookupPath('.vite', 'build', 'preload.cjs')).length > 0,
    'Preload paketi eksik.',
  );
  assert(
    extractFile(asarPath, archiveLookupPath('.vite', 'renderer', 'main_window', 'index.html'))
      .length > 0,
    'Renderer girişi eksik.',
  );

  const asarFiles = listPackage(asarPath)
    .map((entry) => normalizeArchiveListEntry(entry))
    .filter((entry) => !statFile(asarPath, entry.lookupPath, false).files)
    .map((entry) => entry.portablePath);
  const sourceMaps = asarFiles.filter((entry) => entry.endsWith('.map'));
  assert(sourceMaps.length === 0, `Üretim ASAR source map içeriyor: ${sourceMaps.join(', ')}`);

  for (const entry of asarFiles.filter(
    (file) => file.startsWith('.vite/') && /\.[cm]?js$/u.test(file),
  )) {
    const source = extractFile(asarPath, archiveLookupPath(...entry.split('/'))).toString('utf8');
    const marker = source.match(
      /QUOTAWING_E2E|resilienceFixture|refresh-canary-|fixture-vault|refreshFixtureMonitor|PRODUCTION_SMOKE|runtime\.snapshot|app\.requestQuit|operational-neon-v1|fixture-account-|__quotawing_e2e|quotawing-e2e|E2E_(?:CONTROL|RENDERER)/u,
    );
    assert(!marker, `Üretim paketinde test kodu bulundu: ${entry} (${marker?.[0]})`);
  }

  const betterSqlitePrefix = 'node_modules/better-sqlite3/';
  const expectedBetterSqlitePrebuild = `${betterSqlitePrefix}prebuilds/${expectedPlatform}-${expectedArch}.node`;
  const unexpectedBetterSqliteFiles = asarFiles.filter((entry) => {
    if (!entry.startsWith(betterSqlitePrefix)) return false;
    return !(
      entry === `${betterSqlitePrefix}package.json` ||
      entry === `${betterSqlitePrefix}LICENSE` ||
      entry.startsWith(`${betterSqlitePrefix}lib/`) ||
      entry === expectedBetterSqlitePrebuild
    );
  });
  assert(
    unexpectedBetterSqliteFiles.length === 0,
    `better-sqlite3 gereksiz kaynak/build/deps dosyaları taşıyor: ${unexpectedBetterSqliteFiles.join(', ')}`,
  );
} else {
  assert(fs.existsSync(appInfo.main), `Ana süreç giriş dosyası eksik: ${appInfo.main}`);
  const mainSource = fs.readFileSync(appInfo.main, 'utf8');
  assert(
    mainSource.includes('operational-neon-v1') && mainSource.includes('refreshFixtureMonitor'),
    'Test paketinde örnek hesaplar veya izleme testi eksik.',
  );
  const preloadPath = path.join(path.dirname(appInfo.main), 'preload.cjs');
  const rendererPath = path.join(
    path.dirname(path.dirname(appInfo.main)),
    'renderer',
    'main_window',
    'index.html',
  );
  assert(fs.existsSync(preloadPath), `Preload paketi eksik: ${preloadPath}`);
  assert(fs.existsSync(rendererPath), `Renderer girişi eksik: ${rendererPath}`);
  assert(
    fs.existsSync(`${appInfo.main}.map`) && fs.existsSync(`${preloadPath}.map`),
    'E2E paketinde main/preload source map dosyaları eksik.',
  );
}

const unpackedRuntimeRoot = asarPath ? `${asarPath}.unpacked` : runtimeRoot;

for (const moduleName of nativeRuntimeModules) {
  const moduleRoot = path.join(unpackedRuntimeRoot, 'node_modules', moduleName);
  const nativeBinaries = collectFiles(moduleRoot, (filePath) => filePath.endsWith('.node'));
  if (moduleName === 'better-sqlite3') {
    const expectedBinary = path.join(
      moduleRoot,
      'prebuilds',
      `${expectedPlatform}-${expectedArch}.node`,
    );
    assert(
      nativeBinaries.length === 1 &&
        path.resolve(nativeBinaries[0]) === path.resolve(expectedBinary),
      `better-sqlite3 için tek hedef binary bekleniyordu: ${nativeBinaries.join(', ')}`,
    );
    if (asarPath) {
      const unpackedFiles = collectFiles(moduleRoot, () => true);
      assert(
        unpackedFiles.length === 1 &&
          path.resolve(unpackedFiles[0]) === path.resolve(expectedBinary),
        `Production unpack alanı yalnız hedef SQLite binary'sini içermeli: ${unpackedFiles.join(', ')}`,
      );
    }
  } else {
    assert(nativeBinaries.length > 0, `Native modül binary dosyası eksik: ${moduleName}`);
  }
  for (const nativeBinary of nativeBinaries) {
    assertBinaryArchitecture(nativeBinary);
  }
}

const localeVerification = verifyPackageLocales(collectPackageLocaleFiles());
const totalSizeBytes = recursiveFileSize(buildDirectory);
const packageInventory = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  platform: expectedPlatform,
  arch: expectedArch,
  packageKind,
  buildDirectory: path.basename(buildDirectory),
  totalSizeBytes,
  totalSizeMiB: totalSizeBytes / (1024 * 1024),
  locale: localeVerification,
  asar: {
    enabled: Boolean(asarPath),
    sizeBytes: asarPath ? fs.statSync(asarPath).size : 0,
  },
  unpacked: {
    sizeBytes: fs.existsSync(unpackedRuntimeRoot) ? recursiveFileSize(unpackedRuntimeRoot) : 0,
  },
};
writeVerificationReport(
  `package-inventory-${expectedPlatform}-${expectedArch}-${packageKind}.json`,
  packageInventory,
);

console.log(
  `Paket bütünlüğü doğrulandı: ${path.basename(buildDirectory)} (${sourcePackage.version}, ${packageKind})`,
);
