import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
const manifestPath = path.join(scriptDirectory, 'asset-inventory.json');
const inventory = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

function relativeToRepository(filePath) {
  const absolutePath = path.resolve(repositoryRoot, filePath);
  const relativePath = path.relative(repositoryRoot, absolutePath);
  if (relativePath === '' || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error(`Asset path repo kökü dışında: ${filePath}`);
  }
  return { absolutePath, relativePath };
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function collectExpectedImageFiles() {
  const declaredPaths = [
    inventory.generatorSource,
    inventory.traySource,
    ...inventory.generatorOutputs,
    ...inventory.releaseInputs.map((entry) => entry.path),
    ...inventory.runtimeMirrors.map((entry) => entry.source),
  ];

  return [...new Set(declaredPaths)]
    .filter((filePath) => path.dirname(filePath) === 'images')
    .map((filePath) => path.basename(filePath))
    .sort((left, right) => left.localeCompare(right));
}

function main() {
  const imagesDirectory = path.join(repositoryRoot, 'images');
  const expectedFiles = collectExpectedImageFiles();
  const actualFiles = fs
    .readdirSync(imagesDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  const unexpectedFiles = actualFiles.filter((fileName) => !expectedFiles.includes(fileName));
  const missingFiles = expectedFiles.filter((fileName) => !actualFiles.includes(fileName));
  const failures = [];

  if (unexpectedFiles.length > 0) {
    failures.push(`Referanssız images çıktıları: ${unexpectedFiles.join(', ')}`);
  }
  if (missingFiles.length > 0) {
    failures.push(`Eksik zorunlu images girdileri: ${missingFiles.join(', ')}`);
  }

  for (const filePath of [
    inventory.generatorSource,
    inventory.traySource,
    ...inventory.generatorOutputs,
    ...inventory.releaseInputs.map((entry) => entry.path),
  ]) {
    const resolved = relativeToRepository(filePath);
    if (!fs.existsSync(resolved.absolutePath) || fs.statSync(resolved.absolutePath).size === 0) {
      failures.push(`Asset yok veya boş: ${resolved.relativePath}`);
    }
  }

  for (const mirror of inventory.runtimeMirrors) {
    const source = relativeToRepository(mirror.source);
    const target = relativeToRepository(mirror.target);
    if (!fs.existsSync(source.absolutePath) || !fs.existsSync(target.absolutePath)) {
      failures.push(`Runtime asset mirror eksik: ${source.relativePath} -> ${target.relativePath}`);
      continue;
    }
    if (sha256(source.absolutePath) !== sha256(target.absolutePath)) {
      failures.push(
        `Runtime asset mirror farklı: ${source.relativePath} -> ${target.relativePath}`,
      );
    }
  }

  if (failures.length > 0) {
    console.error('Asset envanteri geçersiz:');
    failures.forEach((failure) => console.error(`- ${failure}`));
    process.exit(1);
  }

  console.log(
    `Asset envanteri temiz: ${actualFiles.length} images girdisi, ${inventory.runtimeMirrors.length} runtime mirror doğrulandı.`,
  );
}

main();
