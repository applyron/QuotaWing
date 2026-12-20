import { describe, expect, it } from 'vitest';
import { version } from '../../../package.json';
import { APP_DISPLAY_VERSION, getPlatformDisplayName } from '../../config/appMetadata';

describe('app metadata', () => {
  it('exposes the configured display version', () => {
    expect(APP_DISPLAY_VERSION).toBe('v' + version);
  });

  it('maps runtime platform ids to user-friendly labels', () => {
    expect(getPlatformDisplayName('win32')).toBe('Windows');
    expect(getPlatformDisplayName('linux')).toBe('Linux');
    expect(getPlatformDisplayName('freebsd')).toBe('freebsd');
    expect(getPlatformDisplayName(null)).toBe('Unknown');
  });
});
