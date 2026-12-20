import { assertReleaseTarget } from './lib/release-target.mts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const platform = process.argv[2];
const arch = process.argv[3];
const packageJson = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));

const platformNames = {
  win32: 'windows',
  linux: 'linux',
};
const expectedExtensions = {
  win32: ['.exe'],
  linux: ['.deb', '.zip'],
};

if (!platformNames[platform] || !expectedExtensions[platform] || !arch) {
  throw new Error('Kullanım: node scripts/collect-release-artifacts.mjs <win32|linux> <arch>');
}

assertReleaseTarget(platform, arch);
const makeDirectory = path.resolve('out', 'make');
const outputDirectory = path.resolve(
  'release-assets',
  packageJson.version,
  `${platformNames[platform]}-${arch}`,
);
fs.mkdirSync(outputDirectory, { recursive: true });

const sources = {
  '.exe': path.join(
    makeDirectory,
    'nsis',
    arch,
    `QuotaWing-${packageJson.version}-${arch}-Setup.exe`,
  ),
  '.deb': path.join(makeDirectory, 'deb', arch, `quotawing_${packageJson.version}_amd64.deb`),
  '.zip': path.join(
    makeDirectory,
    'zip',
    'linux',
    arch,
    `QuotaWing-linux-${arch}-${packageJson.version}.zip`,
  ),
};
const checksumLines = [];

for (const extension of expectedExtensions[platform]) {
  const suffix = extension === '.exe' ? '_setup' : '';
  const outputName =
    ['QuotaWing', packageJson.version, platformNames[platform], arch].join('_') +
    `${suffix}${extension}`;
  const outputPath = path.join(outputDirectory, outputName);
  fs.copyFileSync(sources[extension], outputPath);

  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(outputPath)) hash.update(chunk);
  const sha256 = hash.digest('hex');
  checksumLines.push(`${sha256}  ${outputName}`);
  console.log(`Dağıtım artifact'i hazırlandı: ${outputPath}`);
}

const checksumPath = path.join(
  outputDirectory,
  `SHA256SUMS_${platformNames[platform]}_${arch}.txt`,
);
fs.writeFileSync(checksumPath, `${checksumLines.join('\n')}\n`, 'utf8');
console.log(`Checksum dosyası hazırlandı: ${checksumPath}`);
