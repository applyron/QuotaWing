import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { afterEach, describe, expect, it } from 'vitest';

function createFile(filePath: string, contents = 'fixture') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
}

function createDirectory(directoryPath: string) {
  fs.mkdirSync(directoryPath, { recursive: true });
}

function copyCleanScript(tempRoot: string) {
  const sourceScript = path.resolve(process.cwd(), 'scripts/clean.mjs');
  const targetScript = path.join(tempRoot, 'scripts', 'clean.mjs');
  createDirectory(path.dirname(targetScript));
  fs.copyFileSync(sourceScript, targetScript);
  return targetScript;
}

function runClean(tempRoot: string, args: string[] = []) {
  const scriptPath = copyCleanScript(tempRoot);
  return execFileSync(process.execPath, [scriptPath, ...args], {
    cwd: tempRoot,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

describe('clean script', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes safe artifacts and preserves unrelated files', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-clean-safe-'));
    tempRoots.push(root);

    createDirectory(path.join(root, 'out', 'package'));
    createFile(path.join(root, '.local-state', 'repo-operation.json'), 'pending operation');
    createFile(path.join(root, '.local-state', 'diagnostic.log'), 'pending diagnosis');
    createFile(path.join(root, '.local-state', 'README.md'), 'user notes');
    createFile(path.join(root, '.vitest', 'results.json'));
    createDirectory(path.join(root, '.vite', 'build'));
    createDirectory(path.join(root, 'coverage'));
    createDirectory(path.join(root, 'test-results'));
    createDirectory(path.join(root, 'playwright-report'));
    createDirectory(path.join(root, 'blob-report'));
    createDirectory(path.join(root, '.tanstack'));
    createDirectory(path.join(root, '.cache'));
    createDirectory(path.join(root, '.npm'));
    createFile(path.join(root, 'dist', 'tsconfig.tsbuildinfo'));
    createFile(path.join(root, 'dist', 'assets', 'stale-renderer.js'));
    createFile(path.join(root, 'repo.tsbuildinfo'));
    createFile(path.join(root, 'src', 'nested.tsbuildinfo'));
    createFile(path.join(root, 'package-lock.json'));
    createFile(path.join(root, '.env'));
    createFile(path.join(root, 'node_modules', 'demo', 'index.js'));

    const stdout = runClean(root);

    expect(stdout).toContain('[clean] Summary:');
    expect(fs.existsSync(path.join(root, 'out'))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.local-state', 'repo-operation.json'), 'utf8')).toBe(
      'pending operation',
    );
    expect(fs.readFileSync(path.join(root, '.local-state', 'diagnostic.log'), 'utf8')).toBe(
      'pending diagnosis',
    );
    expect(fs.readFileSync(path.join(root, '.local-state', 'README.md'), 'utf8')).toBe(
      'user notes',
    );
    expect(fs.existsSync(path.join(root, '.vitest'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.vite'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'coverage'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'test-results'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'playwright-report'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'blob-report'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.tanstack'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.cache'))).toBe(false);
    expect(fs.existsSync(path.join(root, '.npm'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'dist'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'repo.tsbuildinfo'))).toBe(false);

    expect(fs.existsSync(path.join(root, 'src', 'nested.tsbuildinfo'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'package-lock.json'))).toBe(true);
    expect(fs.existsSync(path.join(root, '.env'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'node_modules', 'demo', 'index.js'))).toBe(true);
  });

  it('removes node_modules in full mode', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-clean-full-'));
    tempRoots.push(root);

    createFile(path.join(root, 'node_modules', 'demo', 'index.js'));
    createDirectory(path.join(root, 'out', 'package'));
    createFile(path.join(root, '.local-state', 'repo-operation.json'), 'pending operation');

    const stdout = runClean(root, ['--full']);

    expect(stdout).toContain('full clean');
    expect(fs.existsSync(path.join(root, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'out'))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.local-state', 'repo-operation.json'), 'utf8')).toBe(
      'pending operation',
    );
  });

  it('unlinks an artifact directory symlink without deleting the external target', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-clean-link-'));
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-clean-external-'));
    tempRoots.push(root, external);
    createFile(path.join(external, 'preserved.txt'), 'preserve');
    fs.symlinkSync(external, path.join(root, 'out'), 'dir');

    runClean(root);

    expect(fs.existsSync(path.join(root, 'out'))).toBe(false);
    expect(fs.readFileSync(path.join(external, 'preserved.txt'), 'utf8')).toBe('preserve');
  });

  it('succeeds when no targets exist', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-clean-empty-'));
    tempRoots.push(root);

    const stdout = runClean(root);

    expect(stdout).toContain('failed=0');
    expect(stdout).toContain('skip out');
  });
});
