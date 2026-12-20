import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

interface DeletionTarget {
  path: string;
  identity: { ino: number; dev: number } | null;
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

async function statIfPresent(target: string) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function validateAncestors(target: string): Promise<void> {
  const parents: string[] = [];
  for (let current = path.dirname(target); ; current = path.dirname(current)) {
    parents.unshift(current);
    if (path.dirname(current) === current) break;
  }
  let existingParent = parents[0];
  for (const parent of parents) {
    const stat = await statIfPresent(parent);
    if (!stat) break;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('REMOVAL_TARGET_UNSAFE');
    existingParent = parent;
  }
  await fs.access(existingParent, constants.W_OK | constants.X_OK);
}

async function validateTree(target: string, device: number): Promise<void> {
  const stat = await fs.lstat(target);
  if (stat.isSymbolicLink()) return;
  if (stat.dev !== device) throw new Error('REMOVAL_TARGET_UNSAFE');
  if (!stat.isDirectory()) return;
  await fs.access(target, constants.W_OK | constants.X_OK);
  for (const name of await fs.readdir(target)) {
    await validateTree(path.join(target, name), device);
  }
}

async function validateMounts(target: string): Promise<void> {
  if (process.platform !== 'linux') return;
  const mounts = await fs.readFile('/proc/self/mountinfo', 'utf8');
  for (const line of mounts.trim().split('\n')) {
    const encoded = line.split(' ')[4];
    if (!encoded) throw new Error('REMOVAL_TARGET_UNSAFE');
    const mount = encoded.replace(/\\([0-7]{3})/g, (_, octal: string) =>
      String.fromCharCode(Number.parseInt(octal, 8)),
    );
    if (contains(target, mount)) throw new Error('REMOVAL_TARGET_UNSAFE');
  }
}

export async function verifyDeletionTarget(target: DeletionTarget): Promise<void> {
  await validateAncestors(target.path);
  await validateMounts(target.path);
  const stat = await statIfPresent(target.path);
  if (!stat) {
    if (target.identity) throw new Error('REMOVAL_TARGET_CHANGED');
    return;
  }
  if (
    !target.identity ||
    stat.ino !== target.identity.ino ||
    stat.dev !== target.identity.dev ||
    stat.isSymbolicLink()
  ) {
    throw new Error('REMOVAL_TARGET_CHANGED');
  }
  await validateTree(target.path, stat.dev);
}

export async function preflightDeletionTargets(
  paths: readonly string[],
): Promise<DeletionTarget[]> {
  if (paths.length === 0 || paths.some((target) => !path.isAbsolute(target))) {
    throw new Error('REMOVAL_TARGET_UNSAFE');
  }
  const resolved = [...new Set(paths.map((target) => path.resolve(target)))];
  if (
    resolved.some((target) => contains(target, process.cwd()) || contains(target, os.homedir()))
  ) {
    throw new Error('REMOVAL_TARGET_UNSAFE');
  }
  const roots = resolved.filter(
    (target) => !resolved.some((parent) => parent !== target && contains(parent, target)),
  );
  const targets: DeletionTarget[] = [];
  for (const target of roots) {
    const stat = await statIfPresent(target);
    const item = { path: target, identity: stat ? { ino: stat.ino, dev: stat.dev } : null };
    await verifyDeletionTarget(item);
    targets.push(item);
  }
  return targets;
}
