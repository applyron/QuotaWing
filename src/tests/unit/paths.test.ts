import path from 'path';
import { describe, expect, it } from 'vitest';
import { getManagerStorageDir } from '../../config/managerBrand';
import { getCodexAccountsFallbackPath, getCodexDbPath } from '../../utils/paths';

describe('Codex-only paths', () => {
  it('keeps the database and safe JSON fallback in the manager directory', () => {
    expect(getCodexDbPath()).toBe(path.join(getManagerStorageDir(), 'codex.db'));
    expect(getCodexAccountsFallbackPath()).toBe(
      path.join(getManagerStorageDir(), 'codex-accounts.json'),
    );
  });

  it('does not expose old account-storage path helpers', async () => {
    const paths = await import('../../utils/paths');
    expect(Object.keys(paths).sort()).toEqual(
      [
        'getCodexAccountsFallbackPath',
        'getCodexCliExecutablePath',
        'getCodexDbPath',
        'isWsl',
      ].sort(),
    );
  });
});
