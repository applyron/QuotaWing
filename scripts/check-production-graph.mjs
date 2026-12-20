import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from 'vite';

const repositoryRoot = process.cwd();
const sourceRoot = path.join(repositoryRoot, 'src');
const sourceExtensions = ['.ts', '.tsx', '.css'];
const entryFiles = [
  'src/main.ts',
  'src/codex/desktop/desktopRelay.ts',
  'src/preload.ts',
  'src/renderer.ts',
  'src/codex/codexStore/backupWorker.ts',
  'src/styles/global.css',
];

function normalize(filePath) {
  return path.normalize(path.resolve(filePath));
}

function isProductionSource(filePath) {
  const relativePath = path.relative(sourceRoot, filePath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) return false;
  if (relativePath.startsWith(`tests${path.sep}`)) return false;
  if (relativePath.startsWith(`mocks${path.sep}`)) return false;
  if (filePath.endsWith('.d.ts')) return false;
  return sourceExtensions.includes(path.extname(filePath));
}

function collectProductionSources(directory, result = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectProductionSources(entryPath, result);
    } else if (entry.isFile() && isProductionSource(entryPath)) {
      result.push(normalize(entryPath));
    }
  }
  return result;
}

function resolveSourceImport(importerPath, specifier) {
  if (!specifier || (!specifier.startsWith('.') && !specifier.startsWith('@/'))) return null;

  const cleanSpecifier = specifier.split(/[?#]/, 1)[0];
  const unresolved = cleanSpecifier.startsWith('@/')
    ? path.join(sourceRoot, cleanSpecifier.slice(2))
    : path.resolve(path.dirname(importerPath), cleanSpecifier);
  const extension = path.extname(unresolved);
  const withoutJavaScriptExtension = ['.js', '.jsx', '.mjs'].includes(extension)
    ? unresolved.slice(0, -extension.length)
    : unresolved;
  const candidates = [
    unresolved,
    ...sourceExtensions.map(
      (candidateExtension) => `${withoutJavaScriptExtension}${candidateExtension}`,
    ),
    ...sourceExtensions.map((candidateExtension) =>
      path.join(withoutJavaScriptExtension, `index${candidateExtension}`),
    ),
  ];

  return (
    candidates
      .map(normalize)
      .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) ?? null
  );
}

function collectTypeScriptSpecifiers(filePath, source) {
  const parsed = parseSync(filePath, source);
  if (parsed.errors.length)
    throw new Error(`Cannot parse ${filePath}: ${parsed.errors[0].message}`);
  const specifiers = new Set();
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (
      [
        'ImportDeclaration',
        'ExportAllDeclaration',
        'ExportNamedDeclaration',
        'ImportExpression',
      ].includes(node.type) &&
      typeof node.source?.value === 'string'
    )
      specifiers.add(node.source.value);
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'require' &&
      typeof node.arguments[0]?.value === 'string'
    )
      specifiers.add(node.arguments[0].value);
    for (const child of Object.values(node)) visit(child);
  }
  visit(parsed.program);
  return specifiers;
}

function collectCssSpecifiers(source) {
  return new Set(
    [...source.matchAll(/@import\s+(?:url\()?\s*['"]([^'"]+)['"]/g)].map((match) => match[1]),
  );
}

function collectDependencies(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const specifiers = filePath.endsWith('.css')
    ? collectCssSpecifiers(source)
    : collectTypeScriptSpecifiers(filePath, source);

  return [...specifiers]
    .map((specifier) => resolveSourceImport(filePath, specifier))
    .filter((dependency) => dependency && isProductionSource(dependency));
}

function findUnreachableProductionSources() {
  const productionSources = new Set(collectProductionSources(sourceRoot));
  const reachable = new Set();
  const pending = entryFiles.map((entry) => normalize(path.join(repositoryRoot, entry)));

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || reachable.has(current) || !productionSources.has(current)) continue;
    reachable.add(current);
    pending.push(...collectDependencies(current));
  }

  return [...productionSources]
    .filter((filePath) => !reachable.has(filePath))
    .map((filePath) => path.relative(repositoryRoot, filePath))
    .sort();
}

const unreachableSources = findUnreachableProductionSources();
if (unreachableSources.length > 0) {
  console.error('Üretim girişlerinden erişilemeyen kaynaklar bulundu:');
  unreachableSources.forEach((filePath) => console.error(`- ${filePath}`));
  process.exit(1);
}

console.log('Üretim import grafiği temiz: erişilemeyen kaynak bulunmadı.');
