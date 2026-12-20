import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockBrowserWindow,
  mockBrowserWindowConstructor,
  mockClearCache,
  mockClearStorageData,
  mockFlushStore,
  mockFromPartition,
  mockGetCookies,
  mockLoadUrl,
  mockOn,
  mockOnBeforeRequest,
  mockOnce,
  mockSetWindowOpenHandler,
  mockLoggerWarn,
} = vi.hoisted(() => ({
  mockBrowserWindow: vi.fn(),
  mockBrowserWindowConstructor: vi.fn(),
  mockClearCache: vi.fn(),
  mockClearStorageData: vi.fn(),
  mockFlushStore: vi.fn(),
  mockFromPartition: vi.fn(),
  mockGetCookies: vi.fn(),
  mockLoadUrl: vi.fn(),
  mockOn: vi.fn(),
  mockOnBeforeRequest: vi.fn(),
  mockOnce: vi.fn(),
  mockSetWindowOpenHandler: vi.fn(),
  mockLoggerWarn: vi.fn(),
}));

vi.mock('electron', () => ({
  BrowserWindow: mockBrowserWindow,
  session: {
    fromPartition: mockFromPartition,
  },
}));

vi.mock('../../utils/logger', () => ({
  logger: {
    warn: mockLoggerWarn,
  },
}));

import {
  clearCodexLoginBrowserPartition,
  createCodexLoginBrowserNavigationPolicy,
  flushCodexLoginBrowserPartition,
  isAllowedCodexLoginBrowserNavigation,
  openCodexLoginBrowserWindow,
  probeCodexLoginBrowserPartitionHealth,
} from '@/codex/codexLoginBrowserWindowService';

const AUTH_URL =
  'https://auth.openai.com/oauth/authorize?client_id=codex&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback';
const AUTH_URL_WITH_EXPLICIT_REDIRECT =
  'https://chatgpt.com/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fcallback';
const APP_SERVER_CALLBACK =
  'http://localhost:1455/auth/callback?code=authorization-code&state=complete';
const APP_SERVER_SUCCESS =
  'http://localhost:1455/success?id_token=header.payload.signature&state=complete';

describe('Codex login browser window service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClearCache.mockResolvedValue(undefined);
    mockClearStorageData.mockResolvedValue(undefined);
    mockFlushStore.mockResolvedValue(undefined);
    mockGetCookies.mockResolvedValue([]);
    mockFromPartition.mockReturnValue({
      clearCache: mockClearCache,
      clearStorageData: mockClearStorageData,
      cookies: {
        flushStore: mockFlushStore,
        get: mockGetCookies,
      },
      webRequest: {
        onBeforeRequest: mockOnBeforeRequest,
      },
    });
    const fakeWindow = {
      close: vi.fn(),
      isDestroyed: vi.fn(() => false),
      loadURL: mockLoadUrl,
      once: mockOnce,
      webContents: {
        on: mockOn,
        setWindowOpenHandler: mockSetWindowOpenHandler,
      },
    };
    mockBrowserWindow.mockImplementation(
      class {
        constructor(options: unknown) {
          mockBrowserWindowConstructor(options);
          return fakeWindow;
        }
      } as never,
    );
  });

  it('allows OpenAI and ChatGPT login navigation while blocking loopback without redirect policy', () => {
    expect(isAllowedCodexLoginBrowserNavigation('about:blank')).toBe(true);
    expect(isAllowedCodexLoginBrowserNavigation('https://chatgpt.com/auth')).toBe(true);
    expect(isAllowedCodexLoginBrowserNavigation('https://auth.openai.com/oauth')).toBe(true);
    expect(isAllowedCodexLoginBrowserNavigation('http://127.0.0.1:1455/callback')).toBe(false);
    expect(isAllowedCodexLoginBrowserNavigation('https://evil.example/login')).toBe(false);
    expect(isAllowedCodexLoginBrowserNavigation('http://chatgpt.com/auth')).toBe(false);
  });

  it('allows the app-server callback and completion page on the redirect origin', () => {
    const policy = createCodexLoginBrowserNavigationPolicy(AUTH_URL);

    expect(isAllowedCodexLoginBrowserNavigation(APP_SERVER_CALLBACK, policy)).toBe(true);
    expect(isAllowedCodexLoginBrowserNavigation(APP_SERVER_SUCCESS, policy)).toBe(true);
    expect(
      isAllowedCodexLoginBrowserNavigation('http://127.0.0.1:1455/success?id_token=test', policy),
    ).toBe(false);
    expect(
      isAllowedCodexLoginBrowserNavigation('http://localhost:1456/success?id_token=test', policy),
    ).toBe(false);
    expect(
      isAllowedCodexLoginBrowserNavigation('http://localhost:1455/callback?id_token=test', policy),
    ).toBe(false);
    expect(
      isAllowedCodexLoginBrowserNavigation('https://localhost:1455/success?id_token=test', policy),
    ).toBe(false);
  });

  it('allows only the explicit loopback redirect origin and path from the auth url', () => {
    const policy = createCodexLoginBrowserNavigationPolicy(AUTH_URL_WITH_EXPLICIT_REDIRECT);

    expect(
      isAllowedCodexLoginBrowserNavigation('http://127.0.0.1:1455/callback?code=123#done', policy),
    ).toBe(true);
    expect(
      isAllowedCodexLoginBrowserNavigation('http://127.0.0.1:1456/callback?code=123', policy),
    ).toBe(false);
    expect(
      isAllowedCodexLoginBrowserNavigation('http://127.0.0.1:1455/other?code=123', policy),
    ).toBe(false);
    expect(
      isAllowedCodexLoginBrowserNavigation('https://127.0.0.1:1455/callback?code=123', policy),
    ).toBe(false);
    expect(
      isAllowedCodexLoginBrowserNavigation('http://localhost:1455/callback?code=123', policy),
    ).toBe(false);
  });

  it('blocks loopback navigation without a trusted auth URL redirect contract', () => {
    const missingRedirectPolicy = createCodexLoginBrowserNavigationPolicy(
      'https://auth.openai.com/oauth/authorize?client_id=codex',
    );
    const invalidPolicy = createCodexLoginBrowserNavigationPolicy(
      'https://evil.example/auth?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback',
    );

    expect(
      isAllowedCodexLoginBrowserNavigation(
        'http://localhost:1455/success?id_token=test',
        missingRedirectPolicy,
      ),
    ).toBe(false);
    expect(
      isAllowedCodexLoginBrowserNavigation(
        'http://localhost:1455/auth/callback?code=test',
        invalidPolicy,
      ),
    ).toBe(false);
  });

  it('opens an isolated sandboxed window with the requested persistent partition', () => {
    openCodexLoginBrowserWindow({
      url: AUTH_URL,
      partition: 'persist:quotawing-test',
    });

    expect(mockBrowserWindowConstructor).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          partition: 'persist:quotawing-test',
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
        }),
      }),
    );
    expect(mockLoadUrl).toHaveBeenCalledWith(AUTH_URL);
    expect(mockFromPartition).toHaveBeenCalledWith('persist:quotawing-test');
    expect(mockOnBeforeRequest).toHaveBeenCalledWith(expect.any(Function));
  });

  it('applies the same policy to popups, top-level navigation, and web requests', () => {
    openCodexLoginBrowserWindow({
      url: AUTH_URL,
      partition: 'persist:quotawing-test',
    });

    mockLoadUrl.mockClear();
    const popupHandler = mockSetWindowOpenHandler.mock.calls[0][0] as (input: { url: string }) => {
      action: 'deny';
    };
    expect(popupHandler({ url: APP_SERVER_CALLBACK })).toEqual({
      action: 'deny',
    });
    expect(mockLoadUrl).toHaveBeenCalledWith(APP_SERVER_CALLBACK);

    mockLoadUrl.mockClear();
    expect(popupHandler({ url: 'http://localhost:1456/success?code=123' })).toEqual({
      action: 'deny',
    });
    expect(mockLoadUrl).not.toHaveBeenCalled();

    const willNavigateHandler = mockOn.mock.calls.find(
      ([eventName]) => eventName === 'will-navigate',
    )?.[1] as (event: { preventDefault: () => void }, url: string) => void;
    const allowedEvent = { preventDefault: vi.fn() };
    willNavigateHandler(allowedEvent, APP_SERVER_SUCCESS);
    expect(allowedEvent.preventDefault).not.toHaveBeenCalled();

    const blockedEvent = { preventDefault: vi.fn() };
    willNavigateHandler(blockedEvent, 'http://localhost:1455/other?code=123');
    expect(blockedEvent.preventDefault).toHaveBeenCalledTimes(1);

    const beforeRequestHandler = mockOnBeforeRequest.mock.calls[0][0] as (
      details: { url: string; resourceType?: string },
      callback: (result: { cancel: boolean }) => void,
    ) => void;
    const allowedCallback = vi.fn();
    beforeRequestHandler({ url: APP_SERVER_SUCCESS, resourceType: 'mainFrame' }, allowedCallback);
    expect(allowedCallback).toHaveBeenCalledWith({ cancel: false });

    const blockedCallback = vi.fn();
    beforeRequestHandler(
      { url: 'http://localhost:1456/success?code=123', resourceType: 'mainFrame' },
      blockedCallback,
    );
    expect(blockedCallback).toHaveBeenCalledWith({ cancel: true });

    const assetCallback = vi.fn();
    beforeRequestHandler(
      { url: 'https://assets.example.test/app.js', resourceType: 'script' },
      assetCallback,
    );
    expect(assetCallback).toHaveBeenCalledWith({ cancel: false });
  });

  it('never writes callback query secrets to navigation logs', () => {
    openCodexLoginBrowserWindow({
      url: AUTH_URL,
      partition: 'persist:quotawing-test',
    });

    const beforeRequestHandler = mockOnBeforeRequest.mock.calls[0][0] as (
      details: { url: string; resourceType?: string },
      callback: (result: { cancel: boolean }) => void,
    ) => void;
    beforeRequestHandler(
      {
        url: 'http://localhost:1455/other?id_token=raw-secret-token&code=raw-secret-code',
        resourceType: 'mainFrame',
      },
      vi.fn(),
    );

    const didFailLoadHandler = mockOn.mock.calls.find(
      ([eventName]) => eventName === 'did-fail-load',
    )?.[1] as (event: unknown, errorCode: number, errorDescription: string, url: string) => void;
    didFailLoadHandler(
      undefined,
      -20,
      'ERR_BLOCKED_BY_CLIENT',
      'http://localhost:1455/other?id_token=second-secret',
    );

    const warnings = mockLoggerWarn.mock.calls.flat().join('\n');
    expect(warnings).toContain('http://localhost:1455/other');
    expect(warnings).not.toContain('raw-secret-token');
    expect(warnings).not.toContain('raw-secret-code');
    expect(warnings).not.toContain('second-secret');
    expect(warnings).not.toContain('id_token=');
  });

  it('clears only QuotaWing login partitions', async () => {
    await clearCodexLoginBrowserPartition('persist:quotawing-test');
    await clearCodexLoginBrowserPartition('persist:other');

    expect(mockFromPartition).toHaveBeenCalledTimes(1);
    expect(mockFromPartition).toHaveBeenCalledWith('persist:quotawing-test');
    expect(mockClearStorageData).toHaveBeenCalledTimes(1);
    expect(mockClearCache).toHaveBeenCalledTimes(1);
  });

  it('flushes only QuotaWing login partition cookies', async () => {
    await flushCodexLoginBrowserPartition('persist:quotawing-test');
    await flushCodexLoginBrowserPartition('persist:other');

    expect(mockFromPartition).toHaveBeenCalledTimes(1);
    expect(mockFromPartition).toHaveBeenCalledWith('persist:quotawing-test');
    expect(mockFlushStore).toHaveBeenCalledTimes(1);
  });

  it('probes only QuotaWing login partitions for OpenAI cookie presence', async () => {
    mockGetCookies
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ name: 'session', value: 'raw-secret' }])
      .mockResolvedValueOnce([]);

    await expect(probeCodexLoginBrowserPartitionHealth('persist:quotawing-test')).resolves.toEqual({
      checkedAt: expect.any(Number),
      health: 'healthy',
      hasOpenAiCookies: true,
    });
    await expect(probeCodexLoginBrowserPartitionHealth('persist:other')).resolves.toEqual({
      checkedAt: expect.any(Number),
      health: 'corrupted',
      hasOpenAiCookies: false,
    });

    expect(mockFromPartition).toHaveBeenCalledTimes(1);
    expect(mockFromPartition).toHaveBeenCalledWith('persist:quotawing-test');
    expect(mockGetCookies).toHaveBeenCalledTimes(3);
  });

  it('does not log cookie names or values when cookie probing fails', async () => {
    mockGetCookies.mockRejectedValueOnce(new Error('cookie raw-secret failed'));

    await expect(probeCodexLoginBrowserPartitionHealth('persist:quotawing-test')).resolves.toEqual({
      checkedAt: expect.any(Number),
      health: 'corrupted',
      hasOpenAiCookies: false,
    });

    const warnings = mockLoggerWarn.mock.calls.flat().join('\n');
    expect(warnings).toContain('Failed to probe Codex login partition cookie health');
    expect(warnings).not.toContain('session=');
    expect(warnings).not.toContain('raw-secret');
  });
});
