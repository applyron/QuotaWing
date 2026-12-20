import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stableStringify } from '@/utils/deterministicJson';
import { writePrivateFileAtomically } from '@/utils/privateAtomicFile';
import { redactSecretsFromText } from '@/utils/secretRedaction';

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('shared security utilities', () => {
  it('keeps deterministic JSON hashes compatible across object key order', () => {
    const left = { z: 1, nested: { beta: true, alpha: ['x', 2] } };
    const right = { nested: { alpha: ['x', 2], beta: true }, z: 1 };
    const expected = '{"nested":{"alpha":["x",2],"beta":true},"z":1}';

    expect(stableStringify(left)).toBe(expected);
    expect(stableStringify(right)).toBe(expected);
    expect(createHash('sha256').update(stableStringify(left)).digest('hex')).toBe(
      '8ceb94771b922b25515c01e8e77baf9a32523c0cb18f69312e3285ab3d7c243a',
    );
  });

  it('writes atomically with private permissions', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-private-write-'));
    roots.push(root);
    const target = path.join(root, 'nested', 'state.json');

    writePrivateFileAtomically(target, '{"safe":true}\n');

    expect(fs.readFileSync(target, 'utf8')).toBe('{"safe":true}\n');
    if (process.platform !== 'win32') expect(fs.statSync(target).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(target))).toEqual(['state.json']);
  });

  it('removes the temporary file when atomic replacement fails', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-private-write-failure-'));
    roots.push(root);
    const target = path.join(root, 'state.json');
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('rename failed');
    });

    expect(() => writePrivateFileAtomically(target, 'payload')).toThrow('rename failed');
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('redacts bearer and inline secret values without changing safe text', () => {
    const redacted = redactSecretsFromText(
      'Authorization: Bearer access.secret token=raw-token client_secret="client-value" safe=yes',
    );

    expect(redacted).toBe(
      'Authorization: [REDACTED] [REDACTED] token=[REDACTED] client_secret=[REDACTED] safe=yes',
    );
    expect(redacted).not.toContain('access.secret');
    expect(redacted).not.toContain('raw-token');
    expect(redacted).not.toContain('client-value');
  });
});
