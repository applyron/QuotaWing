import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_CONFIG } from '../../types/config';

describe('ConfigManager', () => {
  let tempDir: string;
  let configPath: string;

  beforeEach(() => {
    vi.resetModules();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-config-'));
    configPath = path.join(tempDir, 'gui_config.json');
    vi.doMock('../../config/managerBrand', () => ({
      getManagerConfigPath: () => configPath,
    }));
    vi.doMock('../../utils/logger', () => ({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    }));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('starts with the exact Codex-only default config', async () => {
    const { ConfigManager } = await import('../../ipc/config/manager');
    expect(ConfigManager.loadConfig()).toEqual(DEFAULT_APP_CONFIG);
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(DEFAULT_APP_CONFIG);
  });

  it('drops every unknown field while normalizing supported values', async () => {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        ...DEFAULT_APP_CONFIG,
        language: 'de',
        grid_layout: '3-col',
        theme: 'sepia',
        removed_feature: { enabled: true },
        old_target: 'other',
        default_export_path: '/old/transfer/directory',
      }),
      'utf8',
    );

    const { ConfigManager } = await import('../../ipc/config/manager');
    const loaded = ConfigManager.loadConfig();
    const persisted = JSON.parse(fs.readFileSync(configPath, 'utf8'));

    expect(loaded).toEqual(DEFAULT_APP_CONFIG);
    expect(persisted).toEqual(DEFAULT_APP_CONFIG);
    expect(Object.keys(persisted).sort()).toEqual(Object.keys(DEFAULT_APP_CONFIG).sort());
    expect(persisted).not.toHaveProperty('grid_layout');
    expect(persisted.theme).toBe('system');
  });

  it('backs up invalid JSON and replaces it with defaults', async () => {
    fs.writeFileSync(configPath, '{invalid json', 'utf8');
    const { ConfigManager } = await import('../../ipc/config/manager');

    expect(ConfigManager.loadConfig()).toEqual(DEFAULT_APP_CONFIG);
    expect(fs.readdirSync(tempDir).some((name) => name.endsWith('.invalid.json'))).toBe(true);
  });
});
