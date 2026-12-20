import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_APP_CONFIG } from '../../types/config';

const mockGetCachedConfig = vi.fn();
const mockLoadConfig = vi.fn();
const mockSaveConfig = vi.fn();
const mockSyncAutoStart = vi.fn();
const mockUpdateTrayMenu = vi.fn();

vi.mock('../../ipc/config/manager', () => ({
  ConfigManager: {
    getCachedConfig: mockGetCachedConfig,
    loadConfig: mockLoadConfig,
    saveConfig: mockSaveConfig,
  },
}));

vi.mock('../../utils/autoStart', () => ({
  syncAutoStart: mockSyncAutoStart,
}));

vi.mock('../../utils/logger', () => ({
  logger: {},
}));

vi.mock('../../ipc/tray/handler', () => ({
  updateTrayMenu: mockUpdateTrayMenu,
}));

describe('config handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCachedConfig.mockReturnValue(DEFAULT_APP_CONFIG);
    mockLoadConfig.mockReturnValue(DEFAULT_APP_CONFIG);
    mockSaveConfig.mockResolvedValue(undefined);
  });

  it('persists general configuration without starting a polling service', async () => {
    const { saveConfig } = await import('../../ipc/config/handlers');
    const nextConfig = {
      ...DEFAULT_APP_CONFIG,
      language: 'en',
    };
    mockGetCachedConfig.mockReturnValueOnce(DEFAULT_APP_CONFIG).mockReturnValue(nextConfig);

    await saveConfig(nextConfig);

    expect(mockSaveConfig).toHaveBeenCalledWith(nextConfig);
    expect(mockUpdateTrayMenu).toHaveBeenCalledWith('en');
  });
});
