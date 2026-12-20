import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetSetting, mockSetSetting } = vi.hoisted(() => ({
  mockGetSetting: vi.fn(),
  mockSetSetting: vi.fn(),
}));

vi.mock('../../codex/codexAdapter/localSettings', () => ({
  getLocalCodexSetting: mockGetSetting,
  setLocalCodexSetting: mockSetSetting,
}));

describe('Codex pending activation local-only davranışı', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('pending aktivasyonu local setting üzerinden okur', async () => {
    const pendingActivation = {
      runtimeId: 'global-local',
      recordId: 'codex-1',
      requestedAt: 1_700_000_000_000,
    };
    mockGetSetting.mockReturnValue(pendingActivation);

    const { readPendingCodexActivation } =
      await import('../../codex/codexAdapter/pendingActivation');

    await expect(readPendingCodexActivation()).resolves.toEqual(pendingActivation);
    expect(mockGetSetting).toHaveBeenCalledWith('codex.pendingActivation', null, { strict: true });
  });

  it('pending aktivasyonu local setting içine yazar', async () => {
    const pendingActivation = {
      runtimeId: 'global-local' as const,
      recordId: 'codex-1',
      requestedAt: 1_700_000_000_000,
      appliedAt: 1_700_000_001_000,
    };

    const { writePendingCodexActivation } =
      await import('../../codex/codexAdapter/pendingActivation');

    await expect(writePendingCodexActivation(pendingActivation)).resolves.toBeUndefined();
    expect(mockSetSetting).toHaveBeenCalledWith('codex.pendingActivation', pendingActivation, {
      strict: true,
    });
  });
});
