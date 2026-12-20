import { BrowserWindow, session as electronSession } from 'electron';
import { logger } from '../utils/logger';
import {
  createCodexLoginBrowserNavigationPolicy,
  isAllowedCodexLoginBrowserNavigation,
} from './codexLoginBrowserNavigationPolicy';
import type { CodexLoginBrowserNavigationPolicy } from './codexLoginBrowserNavigationPolicy';
import type { CodexLoginPartitionHealth } from './codexLoginPartitionStore';

export {
  createCodexLoginBrowserNavigationPolicy,
  isAllowedCodexLoginBrowserNavigation,
} from './codexLoginBrowserNavigationPolicy';
export type { CodexLoginBrowserNavigationPolicy } from './codexLoginBrowserNavigationPolicy';

export interface CodexLoginBrowserWindowHandle {
  closed: Promise<void>;
  close: () => void;
}

const CODEX_LOGIN_PARTITION_PREFIX = 'persist:quotawing-';
const CODEX_LOGIN_COOKIE_PROBE_URLS = [
  'https://chatgpt.com',
  'https://auth.openai.com',
  'https://openai.com',
];

interface CodexLoginBrowserPartitionHealthProbe {
  checkedAt: number;
  health: Extract<CodexLoginPartitionHealth, 'healthy' | 'stale' | 'corrupted'>;
  hasOpenAiCookies: boolean;
}

function normalizeCodexLoginBrowserUrl(
  rawUrl: string,
  policy: CodexLoginBrowserNavigationPolicy,
): string {
  if (!isAllowedCodexLoginBrowserNavigation(rawUrl, policy)) {
    throw new Error('Codex login host is not allowed.');
  }

  return new URL(rawUrl).toString();
}

function summarizeNavigationUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}

export function openCodexLoginBrowserWindow(input: {
  url: string;
  partition: string;
  show?: boolean;
}): CodexLoginBrowserWindowHandle {
  if (!input.partition.startsWith(CODEX_LOGIN_PARTITION_PREFIX)) {
    throw new Error('CODEX_LOGIN_PARTITION_INVALID');
  }

  const navigationPolicy = createCodexLoginBrowserNavigationPolicy(input.url);
  const initialUrl = normalizeCodexLoginBrowserUrl(input.url, navigationPolicy);
  const browserSession = electronSession.fromPartition(input.partition);
  const loginWindow = new BrowserWindow({
    width: 980,
    height: 760,
    show: input.show ?? true,
    autoHideMenuBar: true,
    title: 'Codex Login',
    webPreferences: {
      partition: input.partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
    },
  });

  const closed = new Promise<void>((resolve) => {
    loginWindow.once('closed', () => {
      browserSession.webRequest.onBeforeRequest(null);
      resolve();
    });
  });

  loginWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedCodexLoginBrowserNavigation(url, navigationPolicy)) {
      void loginWindow.loadURL(url);
    } else {
      logger.warn(`Blocked Codex login popup navigation attempt: ${summarizeNavigationUrl(url)}`);
    }

    return { action: 'deny' };
  });

  loginWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (isAllowedCodexLoginBrowserNavigation(navigationUrl, navigationPolicy)) {
      return;
    }

    event.preventDefault();
    logger.warn(
      `Blocked Codex login top-level navigation attempt: ${summarizeNavigationUrl(navigationUrl)}`,
    );
  });

  loginWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, url) => {
    logger.warn(
      `Codex login window failed to load: ${errorCode} ${errorDescription} ${summarizeNavigationUrl(url)}`,
    );
  });

  browserSession.webRequest.onBeforeRequest((details, callback) => {
    const isNavigationRequest =
      details.resourceType === 'mainFrame' ||
      details.resourceType === 'subFrame' ||
      typeof details.resourceType === 'undefined';
    const cancel =
      isNavigationRequest && !isAllowedCodexLoginBrowserNavigation(details.url, navigationPolicy);
    if (cancel) {
      logger.warn(`Blocked Codex login browser request: ${summarizeNavigationUrl(details.url)}`);
    }
    callback({ cancel });
  });

  void loginWindow.loadURL(initialUrl);

  return {
    closed,
    close: () => {
      if (!loginWindow.isDestroyed()) {
        loginWindow.close();
      }
    },
  };
}

export async function clearCodexLoginBrowserPartition(partition: string): Promise<void> {
  if (!partition.startsWith(CODEX_LOGIN_PARTITION_PREFIX)) {
    return;
  }

  const browserSession = electronSession.fromPartition(partition);
  await browserSession.clearStorageData().catch((error) => {
    logger.warn(`Failed to clear Codex login partition storage for ${partition}`, error);
  });
  await browserSession.clearCache().catch((error) => {
    logger.warn(`Failed to clear Codex login partition cache for ${partition}`, error);
  });
}

export async function flushCodexLoginBrowserPartition(partition: string): Promise<void> {
  if (!partition.startsWith(CODEX_LOGIN_PARTITION_PREFIX)) {
    return;
  }

  const browserSession = electronSession.fromPartition(partition);
  await browserSession.cookies.flushStore().catch((error) => {
    logger.warn(`Failed to flush Codex login partition cookies for ${partition}`, error);
  });
}

export async function probeCodexLoginBrowserPartitionHealth(
  partition: string,
): Promise<CodexLoginBrowserPartitionHealthProbe> {
  const checkedAt = Date.now();
  if (!partition.startsWith(CODEX_LOGIN_PARTITION_PREFIX)) {
    return {
      checkedAt,
      health: 'corrupted',
      hasOpenAiCookies: false,
    };
  }

  try {
    const browserSession = electronSession.fromPartition(partition);
    const cookieBuckets = await Promise.all(
      CODEX_LOGIN_COOKIE_PROBE_URLS.map((url) => browserSession.cookies.get({ url })),
    );
    const hasOpenAiCookies = cookieBuckets.some((cookies) => cookies.length > 0);
    return {
      checkedAt,
      health: hasOpenAiCookies ? 'healthy' : 'stale',
      hasOpenAiCookies,
    };
  } catch {
    logger.warn(`Failed to probe Codex login partition cookie health for ${partition}`);
    return {
      checkedAt,
      health: 'corrupted',
      hasOpenAiCookies: false,
    };
  }
}
