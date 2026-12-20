import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockOpenExternal } = vi.hoisted(() => ({
  mockOpenExternal: vi.fn(),
}));

vi.mock('electron', () => ({
  shell: { openExternal: mockOpenExternal },
}));

import { normalizeExternalNavigationUrl, openExternalWithPolicy } from '@/utils/externalNavigation';

describe('Codex external navigation policy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOpenExternal.mockResolvedValue(undefined);
  });

  it('allows only approved OpenAI and ChatGPT hosts over HTTPS', () => {
    expect(normalizeExternalNavigationUrl('codex_login', 'https://chatgpt.com/auth/login')).toBe(
      'https://chatgpt.com/auth/login',
    );
    expect(normalizeExternalNavigationUrl('codex_login', 'https://auth.openai.com/login')).toBe(
      'https://auth.openai.com/login',
    );
    expect(() =>
      normalizeExternalNavigationUrl('codex_login', 'http://chatgpt.com/auth/login'),
    ).toThrow('Codex login links must use HTTPS.');
    expect(() =>
      normalizeExternalNavigationUrl('codex_login', 'https://evil.example/login'),
    ).toThrow('Codex login host is not allowed.');
  });

  it('opens Codex login with the system handler', async () => {
    await openExternalWithPolicy({
      intent: 'codex_login',
      url: 'https://chatgpt.com/auth/login',
    });
    expect(mockOpenExternal).toHaveBeenCalledWith('https://chatgpt.com/auth/login');
  });
});
