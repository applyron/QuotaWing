import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getManagerStorageDir } from '@/config/managerBrand';

describe('test environment isolation', () => {
  it('keeps unit-test application data under the process-local test home', () => {
    const testHome = process.env.QUOTAWING_TEST_HOME;

    expect(testHome).toBeTruthy();
    expect(process.env.HOME).toBe(testHome);
    expect(os.homedir()).toBe(testHome);
    expect(process.env.CODEX_HOME).toBe(path.join(os.homedir(), '.codex'));
    expect(path.resolve(getManagerStorageDir()).startsWith(path.resolve(testHome ?? ''))).toBe(
      true,
    );
  });
});
