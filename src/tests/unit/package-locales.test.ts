import { describe, expect, it } from 'vitest';
import { verifyPackageLocales } from '../../../scripts/lib/package-locales.mjs';
import {
  createArchiveLookupPath,
  normalizeArchiveListEntry,
} from '../../../scripts/lib/package-archive-paths.mjs';

describe('production package locale and archive validation', () => {
  it('accepts only the required Turkish and US English locales plus optional English', () => {
    expect(
      verifyPackageLocales([
        { name: 'en-US.pak', sizeBytes: 400_000 },
        { name: 'tr.pak', sizeBytes: 420_000 },
        { name: 'en.pak', sizeBytes: 390_000 },
      ]),
    ).toMatchObject({ fileCount: 3, passed: true });
    expect(() =>
      verifyPackageLocales([
        { name: 'en-US.pak', sizeBytes: 400_000 },
        { name: 'tr.pak', sizeBytes: 420_000 },
        { name: 'de.pak', sizeBytes: 390_000 },
      ]),
    ).toThrow('PACKAGE_LOCALE_NOT_ALLOWED:de.pak');
    expect(() => verifyPackageLocales([{ name: 'tr.pak', sizeBytes: 420_000 }])).toThrow(
      'PACKAGE_LOCALE_REQUIRED_MISSING:en-US.pak',
    );
  });

  it('accepts locale sizes without a ceiling and rejects duplicate locale identities', () => {
    expect(
      verifyPackageLocales([
        { name: 'en-US.pak', sizeBytes: 1_500_000 },
        { name: 'tr.pak', sizeBytes: 1_000_000 },
      ]),
    ).toMatchObject({ passed: true, sizeBytes: 2_500_000 });
    expect(() =>
      verifyPackageLocales([
        { name: 'en-US.pak', sizeBytes: 400_000 },
        { name: 'tr.pak', sizeBytes: 420_000 },
        { name: 'tr.pak', sizeBytes: 420_000 },
      ]),
    ).toThrow('PACKAGE_LOCALE_DUPLICATE:tr.pak');
  });

  it('uses host-native ASAR lookup paths while keeping report paths portable', () => {
    expect(createArchiveLookupPath(['.vite', 'build', 'main.cjs'], 'win32')).toBe(
      String.raw`.vite\build\main.cjs`,
    );
    expect(createArchiveLookupPath(['.vite', 'build', 'main.cjs'], 'linux')).toBe(
      '.vite/build/main.cjs',
    );
    expect(
      normalizeArchiveListEntry(
        String.raw`\node_modules\better-sqlite3\prebuilds\win32-x64.node`,
        'win32',
      ),
    ).toEqual({
      lookupPath: String.raw`node_modules\better-sqlite3\prebuilds\win32-x64.node`,
      portablePath: 'node_modules/better-sqlite3/prebuilds/win32-x64.node',
    });
  });
});
