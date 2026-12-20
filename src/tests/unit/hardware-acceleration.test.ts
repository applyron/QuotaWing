import { describe, expect, it } from 'vitest';

import {
  shouldDisableHardwareAcceleration,
  shouldDisableVulkanForWayland,
} from '../../main/hardwareAcceleration';

describe('shouldDisableHardwareAcceleration', () => {
  it('keeps GPU acceleration enabled by default', () => {
    expect(
      shouldDisableHardwareAcceleration({
        disableGpuEnv: undefined,
        isPackagedE2E: false,
        platform: 'linux',
        waylandDisplay: undefined,
      }),
    ).toBe(false);
  });

  it('disables GPU acceleration when explicitly opted out', () => {
    expect(
      shouldDisableHardwareAcceleration({
        disableGpuEnv: '1',
        isPackagedE2E: false,
        platform: 'linux',
        waylandDisplay: undefined,
      }),
    ).toBe(true);
  });

  it('disables GPU acceleration during packaged E2E runs', () => {
    expect(
      shouldDisableHardwareAcceleration({
        disableGpuEnv: undefined,
        isPackagedE2E: true,
        platform: 'linux',
        waylandDisplay: undefined,
      }),
    ).toBe(true);
  });

  it('disables GPU acceleration on Linux Wayland', () => {
    expect(
      shouldDisableHardwareAcceleration({
        disableGpuEnv: undefined,
        isPackagedE2E: false,
        platform: 'linux',
        waylandDisplay: 'wayland-0',
      }),
    ).toBe(true);
    expect(
      shouldDisableHardwareAcceleration({
        disableGpuEnv: undefined,
        isPackagedE2E: false,
        platform: 'win32',
        waylandDisplay: 'wayland-0',
      }),
    ).toBe(false);
  });
});

describe('shouldDisableVulkanForWayland', () => {
  it('disables Vulkan on Linux Wayland while preserving other platforms and X11', () => {
    expect(shouldDisableVulkanForWayland({ platform: 'linux', waylandDisplay: 'wayland-0' })).toBe(
      true,
    );
    expect(shouldDisableVulkanForWayland({ platform: 'linux', waylandDisplay: undefined })).toBe(
      false,
    );
    expect(shouldDisableVulkanForWayland({ platform: 'win32', waylandDisplay: 'wayland-0' })).toBe(
      false,
    );
  });
});
