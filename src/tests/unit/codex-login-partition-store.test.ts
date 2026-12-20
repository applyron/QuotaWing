import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/managerBrand', () => ({
  getManagerStorageDir: () => process.env.QUOTAWING_PARTITION_STORE_TEST_DIR ?? os.tmpdir(),
}));

import {
  createCodexLoginPartitionName,
  getCodexLoginPartition,
  getCodexLoginPartitionRecord,
  getCodexLoginPartitionStorePath,
  hasRecoverableCodexLoginPartition,
  markCodexLoginPartitionHealth,
  setCodexLoginPartition,
} from '../../codex/codexLoginPartitionStore';

let tempDir: string;

function readStore(): unknown {
  return JSON.parse(fs.readFileSync(getCodexLoginPartitionStorePath(), 'utf8')) as unknown;
}

function writeStore(payload: unknown): void {
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(getCodexLoginPartitionStorePath(), `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

describe('Codex login partition store', () => {
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-partition-store-'));
    process.env.QUOTAWING_PARTITION_STORE_TEST_DIR = tempDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.QUOTAWING_PARTITION_STORE_TEST_DIR;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates deterministic hash-suffixed partition names', () => {
    const seed = 'repair-account-1';

    expect(createCodexLoginPartitionName(seed)).toBe(createCodexLoginPartitionName(seed));
    expect(createCodexLoginPartitionName(seed)).toMatch(
      /^persist:quotawing-repair-account-1-[a-f0-9]{16}$/,
    );
  });

  it('keeps long seed collisions distinct with the hash suffix', () => {
    const base = `repair-${'a'.repeat(96)}`;
    const first = createCodexLoginPartitionName(`${base}-one`);
    const second = createCodexLoginPartitionName(`${base}-two`);

    expect(first).not.toBe(second);
    expect(first).toMatch(/^persist:quotawing-repair-a+-[a-f0-9]{16}$/);
    expect(second).toMatch(/^persist:quotawing-repair-a+-[a-f0-9]{16}$/);
  });

  it('uses partition fallback when the seed has no safe characters', () => {
    expect(createCodexLoginPartitionName('::::')).toMatch(
      /^persist:quotawing-partition-[a-f0-9]{16}$/,
    );
  });

  it('rejects invalid partition writes', () => {
    expect(() =>
      setCodexLoginPartition({
        identityKey: '',
        partition: createCodexLoginPartitionName('valid'),
      }),
    ).toThrow('CODEX_LOGIN_PARTITION_INVALID');

    expect(() =>
      setCodexLoginPartition({
        identityKey: 'identity-1',
        partition: 'persist:other-partition',
      }),
    ).toThrow('CODEX_LOGIN_PARTITION_INVALID');

    expect(fs.existsSync(getCodexLoginPartitionStorePath())).toBe(false);
  });

  it('filters invalid stored partition records while reading', () => {
    const validPartition = createCodexLoginPartitionName('valid');
    writeStore({
      version: 1,
      identities: {
        valid: {
          partition: validPartition,
          updatedAt: 1,
        },
        unsafe: {
          partition: 'persist:quotawing-invalid space',
          updatedAt: 2,
        },
        wrongPrefix: {
          partition: 'persist:other',
          updatedAt: 3,
        },
      },
    });

    expect(getCodexLoginPartition('valid')).toBe(validPartition);
    expect(getCodexLoginPartitionRecord('valid')).toEqual({
      partition: validPartition,
      identityKey: 'valid',
      source: 'login',
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      lastFlushAt: null,
      lastRecoveryAt: null,
      health: 'healthy',
    });
    expect(getCodexLoginPartition('unsafe')).toBeNull();
    expect(getCodexLoginPartition('wrongPrefix')).toBeNull();
  });

  it('filters invalid source and health values to safe metadata defaults', () => {
    const partition = createCodexLoginPartitionName('valid');
    writeStore({
      version: 1,
      identities: {
        valid: {
          partition,
          identityKey: 'wrong-key',
          source: 'unknown',
          health: 'unknown',
          createdAt: -1,
          updatedAt: 2,
          lastUsedAt: 'never',
          lastFlushAt: 3,
          lastRecoveryAt: null,
        },
      },
    });

    expect(getCodexLoginPartitionRecord('valid')).toEqual({
      partition,
      identityKey: 'valid',
      source: 'login',
      createdAt: 2,
      updatedAt: 2,
      lastUsedAt: null,
      lastFlushAt: 3,
      lastRecoveryAt: null,
      health: 'healthy',
    });
  });

  it('writes through a unique fsynced temp file and renames it over the store', () => {
    const openSpy = vi.spyOn(fs, 'openSync');
    const fsyncSpy = vi.spyOn(fs, 'fsyncSync');
    const renameSpy = vi.spyOn(fs, 'renameSync');
    const partition = createCodexLoginPartitionName('identity-1');

    setCodexLoginPartition({
      identityKey: 'identity-1',
      partition,
    });

    const storePath = getCodexLoginPartitionStorePath();
    expect(openSpy.mock.calls[0]?.[0]).toMatch(
      new RegExp(`codex_login_partitions\\.json\\.tmp\\.${process.pid}\\.`),
    );
    expect(openSpy.mock.calls[0]?.[2]).toBe(0o600);
    expect(fsyncSpy).toHaveBeenCalled();
    expect(renameSpy.mock.calls[0]).toEqual([
      expect.stringContaining(`${storePath}.tmp.`),
      storePath,
    ]);
    if (process.platform !== 'win32') {
      expect((fs.statSync(storePath).mode & 0o777).toString(8)).toBe('600');
    }
    expect(readStore()).toEqual({
      version: 1,
      identities: {
        'identity-1': {
          partition,
          identityKey: 'identity-1',
          source: 'login',
          createdAt: expect.any(Number),
          updatedAt: expect.any(Number),
          lastUsedAt: expect.any(Number),
          lastFlushAt: null,
          lastRecoveryAt: null,
          health: 'healthy',
        },
      },
    });
  });

  it('writes partition health metadata and excludes terminal health from recovery candidates', () => {
    const partition = createCodexLoginPartitionName('identity-1');
    setCodexLoginPartition({
      identityKey: 'identity-1',
      partition,
      source: 'repair',
      health: 'healthy',
      lastUsedAt: 10,
      lastFlushAt: 11,
      now: 12,
    });

    expect(getCodexLoginPartition('identity-1')).toBe(partition);
    expect(hasRecoverableCodexLoginPartition('identity-1')).toBe(true);
    expect(getCodexLoginPartitionRecord('identity-1')).toEqual({
      partition,
      identityKey: 'identity-1',
      source: 'repair',
      createdAt: 12,
      updatedAt: 12,
      lastUsedAt: 10,
      lastFlushAt: 11,
      lastRecoveryAt: null,
      health: 'healthy',
    });

    markCodexLoginPartitionHealth({
      identityKey: 'identity-1',
      health: 'mismatched',
      source: 'recovered',
      lastUsedAt: 13,
      lastRecoveryAt: 14,
      now: 15,
    });

    expect(getCodexLoginPartition('identity-1')).toBeNull();
    expect(hasRecoverableCodexLoginPartition('identity-1')).toBe(false);
    expect(getCodexLoginPartitionRecord('identity-1')).toEqual({
      partition,
      identityKey: 'identity-1',
      source: 'recovered',
      createdAt: 12,
      updatedAt: 15,
      lastUsedAt: 13,
      lastFlushAt: 11,
      lastRecoveryAt: 14,
      health: 'mismatched',
    });
  });

  it('removes the unique temp file when atomic write fails', () => {
    const rmSpy = vi.spyOn(fs, 'rmSync');
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('rename failed');
    });

    expect(() =>
      setCodexLoginPartition({
        identityKey: 'identity-1',
        partition: createCodexLoginPartitionName('identity-1'),
      }),
    ).toThrow('rename failed');

    const cleanupPath = rmSpy.mock.calls.find((call) =>
      String(call[0]).includes('codex_login_partitions.json.tmp.'),
    )?.[0];
    expect(cleanupPath).toBeDefined();
    expect(fs.existsSync(String(cleanupPath))).toBe(false);
  });
});
