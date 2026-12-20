import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCK_RETRY_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);
const RETRY_DELAYS_MS = [150, 300, 600, 1200];
const SUPPORTED_ARGS = new Set(['--full', '--help']);
const SAFE_TARGETS = [
  'out',
  '.vite',
  '.vitest',
  'coverage',
  'test-results',
  'playwright-report',
  'blob-report',
  '.tanstack',
  '.cache',
  'dist',
  '.npm',
];

const scriptPath = fileURLToPath(import.meta.url);
const scriptDirectory = path.dirname(scriptPath);
const repoRoot = path.resolve(scriptDirectory, '..');

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function isMissingError(error) {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR'),
  );
}

function isRetryableLockError(error) {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    LOCK_RETRY_CODES.has(error.code),
  );
}

function resolveRepoPath(relativePath) {
  const absolutePath = path.resolve(repoRoot, relativePath);
  const relativeFromRoot = path.relative(repoRoot, absolutePath);
  if (
    relativeFromRoot === '' ||
    relativeFromRoot.startsWith('..') ||
    path.isAbsolute(relativeFromRoot)
  ) {
    throw new Error(`Refusing to clean path outside the repo root: ${relativePath}`);
  }

  return absolutePath;
}

async function pathExists(targetPath) {
  try {
    await fs.promises.lstat(targetPath);
    return true;
  } catch (error) {
    if (isMissingError(error)) {
      return false;
    }

    throw error;
  }
}

async function removeWithRetries(targetPath) {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await fs.promises.rm(targetPath, {
        recursive: true,
        force: true,
        maxRetries: 0,
      });
      return;
    } catch (error) {
      if (isMissingError(error)) {
        return;
      }

      if (!isRetryableLockError(error) || attempt === RETRY_DELAYS_MS.length) {
        throw error;
      }

      await sleep(RETRY_DELAYS_MS[attempt]);
    }
  }
}

function collectRootTsBuildInfoTargets() {
  return fs
    .readdirSync(repoRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.tsbuildinfo'))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
}

function buildTargetList({ full }) {
  // Local operation state needs a usage review before deletion, including in full mode.
  const targets = [...SAFE_TARGETS, ...collectRootTsBuildInfoTargets()];
  if (full) {
    targets.push('node_modules');
  }

  return [...new Set(targets)];
}

function parseOptions(argv) {
  const unknownArgs = argv.filter((argument) => !SUPPORTED_ARGS.has(argument));
  if (unknownArgs.length > 0) {
    throw new Error(`Unsupported argument(s): ${unknownArgs.join(', ')}`);
  }

  return {
    full: argv.includes('--full'),
    help: argv.includes('--help'),
  };
}

function printHelp() {
  console.log('Usage: node scripts/clean.mjs [--full]');
  console.log('');
  console.log('  --full   Remove the standard build/test outputs plus node_modules');
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const removed = [];
  const skipped = [];
  const failed = [];
  const targets = buildTargetList(options);

  console.log(
    `[clean] Starting ${options.full ? 'full' : 'safe'} clean in ${path.basename(repoRoot)}`,
  );

  for (const relativeTarget of targets) {
    const absoluteTarget = resolveRepoPath(relativeTarget);
    const exists = await pathExists(absoluteTarget);
    if (!exists) {
      skipped.push(relativeTarget);
      console.log(`[clean] skip ${relativeTarget}`);
      continue;
    }

    try {
      await removeWithRetries(absoluteTarget);
      removed.push(relativeTarget);
      console.log(`[clean] removed ${relativeTarget}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push({ target: relativeTarget, message });
      console.error(`[clean] failed ${relativeTarget}: ${message}`);
    }
  }

  console.log(
    `[clean] Summary: removed=${removed.length} skipped=${skipped.length} failed=${failed.length}`,
  );

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[clean] Fatal: ${message}`);
  process.exitCode = 1;
});
