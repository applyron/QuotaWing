import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_CONFIG } from '@/types/config';

const { sync } = vi.hoisted(() => ({ sync: vi.fn() }));
vi.mock('@/platform', () => ({
  getPlatformAdapter: () => ({ platform: 'linux', syncAutoStart: sync }),
}));
vi.mock('@/utils/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() } }));
import { syncAutoStart } from '@/utils/autoStart';

describe('autostart failure contract', () => {
  it('propagates an adapter failure for removal while keeping ordinary startup best-effort', () => {
    sync.mockImplementation(() => {
      throw new Error('autostart removal failed');
    });
    const config = { ...DEFAULT_APP_CONFIG, auto_startup: false };
    expect(() => syncAutoStart(config)).not.toThrow();
    expect(() => syncAutoStart(config, { throwOnError: true })).toThrow('autostart removal failed');
  });
});
