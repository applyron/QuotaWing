import { it, expect } from 'vitest';
import { assertReleaseTarget, releaseVersion } from '../../../scripts/lib/release-target.mts';

it.each(['linux', 'win32'])('only allows exercised %s releases', (platform) => {
  expect(() => assertReleaseTarget(platform, 'x64')).not.toThrow();
  for (const arch of ['arm64', 'armv7l', 'ia32', 'all'])
    expect(() => assertReleaseTarget(platform, arch)).toThrow();
});

it('keeps 1.0.0 for the first release and rejects missing changes or version drift', () => {
  expect(releaseVersion('1.0.0', undefined, ['feat: launch'], 'auto')).toBe('1.0.0');
  expect(() => releaseVersion('1.0.0', 'v1.0.0', [], 'auto')).toThrow();
  expect(() => releaseVersion('1.0.0', 'v1.0.1', ['fix: tray'], 'auto')).toThrow();
});

it.each([
  ['fix: tray', 'auto', '1.2.4'],
  ['feat(tray): show quota', 'auto', '1.3.0'],
  ['feat: view\n\nBREAKING CHANGE: new format', 'auto', '2.0.0'],
  ['fix(auth)!: change storage', 'auto', '2.0.0'],
  ['Add a new view', 'minor', '1.3.0'],
])('versions %s (%s)', (message, scope, expected) => {
  expect(releaseVersion('1.2.3', 'v1.2.3', ['fix: update', message], scope)).toBe(expected);
});
