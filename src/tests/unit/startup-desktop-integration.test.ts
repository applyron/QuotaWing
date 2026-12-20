import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_CONFIG } from '@/types/config';
import {
  isDetachedX11Display,
  prepareStartupDesktopIntegration,
} from '@/main/startupDesktopIntegration';

describe('prepareStartupDesktopIntegration', () => {
  it('skips desktop integration side effects in packaged E2E mode', () => {
    const logger = {
      info: vi.fn(),
    };
    const syncAutoStart = vi.fn();
    const detectAutoStartLaunch = vi.fn(() => true);

    const result = prepareStartupDesktopIntegration({
      config: DEFAULT_APP_CONFIG,
      isPackagedE2E: true,
      logger,
      syncAutoStart,
      detectAutoStartLaunch,
    });

    expect(result).toEqual({ shouldStartHidden: false });
    expect(syncAutoStart).not.toHaveBeenCalled();
    expect(detectAutoStartLaunch).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      'Skipping desktop integration startup side effects in E2E package',
    );
  });

  it('applies desktop integration side effects outside packaged E2E mode', () => {
    const logger = {
      info: vi.fn(),
    };
    const syncAutoStart = vi.fn();
    const detectAutoStartLaunch = vi.fn(() => true);

    const result = prepareStartupDesktopIntegration({
      config: {
        ...DEFAULT_APP_CONFIG,
        auto_startup: true,
      },
      isPackagedE2E: false,
      logger,
      syncAutoStart,
      detectAutoStartLaunch,
    });

    expect(result).toEqual({ shouldStartHidden: true });
    expect(syncAutoStart).toHaveBeenCalledWith({
      ...DEFAULT_APP_CONFIG,
      auto_startup: true,
    });
    expect(detectAutoStartLaunch).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith(
      'Startup: Auto-start detected, window will start hidden',
    );
  });
});

it('keeps a secondary X display off a shared Wayland desktop bus', () => {
  const env = {
    XDG_SESSION_TYPE: 'wayland',
    DISPLAY: ':9',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  };
  expect(isDetachedX11Display('linux', env)).toBe(true);
  expect(isDetachedX11Display('linux', { ...env, WAYLAND_DISPLAY: 'wayland-1' })).toBe(false);
  expect(isDetachedX11Display('linux', { ...env, XDG_SESSION_TYPE: 'x11' })).toBe(false);
  expect(isDetachedX11Display('win32', env)).toBe(false);
});
