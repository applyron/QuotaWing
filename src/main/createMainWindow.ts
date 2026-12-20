import { BrowserWindow } from 'electron';
import type { Event, MessageBoxOptions, RenderProcessGoneDetails, WebContents } from 'electron';
import path from 'path';
import { getRendererRecoveryMessages } from './rendererRecoveryMessages';
import {
  getDeniedWindowOpenHandlerResponse,
  isAllowedMainWindowNavigation,
} from '@/utils/windowSecurity';
/**
 * Renderer entry grafiği senkron olarak bloke olduğunda hiçbir hata kanalı
 * çalışmaz ve belge yükleme olayları hiç tetiklenmez. `dom-ready` ile
 * `unresponsive`, bu durumu "ana iş parçacığı bloke" ile "beklemede kalmış
 * promise" ayrımını yapacak biçimde gözlemlenebilir kılar.
 */
export function registerRendererResponsivenessDiagnostics(
  webContents: Pick<WebContents, 'on'>,
  logger: {
    info: (message: string) => void;
    error: (message: string) => void;
  },
): void {
  webContents.on('dom-ready', () => {
    logger.info('Renderer: dom-ready reached');
  });
  webContents.on('unresponsive', () => {
    logger.error('Renderer: main thread unresponsive');
  });
  webContents.on('responsive', () => {
    logger.info('Renderer: main thread responsive again');
  });
}

type RendererRecoveryWindow = Pick<BrowserWindow, 'isDestroyed'> & {
  webContents: {
    on(event: 'unresponsive', listener: () => void): unknown;
    on(
      event: 'render-process-gone',
      listener: (event: Event, details: RenderProcessGoneDetails) => void,
    ): unknown;
    reload: () => void;
  };
};

export function registerRendererRecoveryHandlers({
  mainWindow,
  logger,
  showMessageBox,
  closeApplication,
  getLanguage,
  now = Date.now,
}: {
  mainWindow: RendererRecoveryWindow;
  logger: { error: (message: string) => void };
  showMessageBox: (options: MessageBoxOptions) => Promise<{ response: number }>;
  closeApplication: () => void;
  getLanguage: () => string;
  now?: () => number;
}): void {
  const crashLoopWindowMs = 60_000;
  let dialogOpen = false;
  let lastCrashAt: number | null = null;

  mainWindow.webContents.on('unresponsive', () => {
    if (dialogOpen || mainWindow.isDestroyed()) {
      return;
    }

    dialogOpen = true;
    const copy = getRendererRecoveryMessages(getLanguage());
    void showMessageBox({
      type: 'warning',
      ...copy.unresponsive,
      buttons: [copy.wait, copy.reload],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
      .then(({ response }) => {
        if (response === 1 && !mainWindow.isDestroyed()) {
          mainWindow.webContents.reload();
        }
      })
      .catch(() => {
        logger.error('Renderer recovery dialog failed for an unresponsive window');
      })
      .finally(() => {
        dialogOpen = false;
      });
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logger.error(`Renderer process gone: ${JSON.stringify(details)}`);
    if (dialogOpen || mainWindow.isDestroyed()) {
      return;
    }

    const occurredAt = now();
    const repeatedCrash = lastCrashAt !== null && occurredAt - lastCrashAt <= crashLoopWindowMs;
    lastCrashAt = occurredAt;
    dialogOpen = true;
    const copy = getRendererRecoveryMessages(getLanguage());

    const options: MessageBoxOptions = repeatedCrash
      ? {
          type: 'error',
          ...copy.repeatedCrash,
          buttons: [copy.close],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        }
      : {
          type: 'error',
          ...copy.crash,
          buttons: [copy.reload, copy.close],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        };

    void showMessageBox(options)
      .then(({ response }) => {
        if (repeatedCrash || response === 1) {
          closeApplication();
        } else if (!mainWindow.isDestroyed()) {
          mainWindow.webContents.reload();
        }
      })
      .catch(() => {
        logger.error('Renderer recovery dialog failed after renderer process exit');
        closeApplication();
      })
      .finally(() => {
        dialogOpen = false;
      });
  });
}

export function focusExistingMainWindow(
  mainWindow: Pick<
    BrowserWindow,
    'hide' | 'isMinimized' | 'restore' | 'isVisible' | 'show' | 'focus'
  >,
  startHidden: boolean,
): true {
  if (startHidden) {
    mainWindow.hide();
    return true;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
  return true;
}

export async function waitForViteServer({
  url,
  logger,
  fetchImpl = fetch,
  maxRetries = 30,
  delayMs = 500,
}: {
  url: string;
  logger: {
    info: (message: string) => void;
    error: (message: string) => void;
  };
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  delayMs?: number;
}): Promise<boolean> {
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    try {
      const response = await fetchImpl(url);
      if (response.ok) {
        logger.info(`createWindow: Vite server ready after ${attempt * delayMs}ms`);
        return true;
      }
    } catch {
      // Server not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  logger.error('createWindow: Vite server did not start in time');
  return false;
}

export async function createOrFocusMainWindow({
  currentWindow,
  startHidden,
  inDevelopment,
  devServerUrl,
  preloadPath,
  rendererName,
  iconPath,
  isPackaged,
  isPackagedE2E,
  logger,
  onCreated,
  onCloseRequested,
  onClosed,
  onFocus,
  onAfterCreate,
  showRendererRecoveryDialog,
  closeApplication,
  getLanguage,
}: {
  currentWindow: BrowserWindow | null;
  startHidden: boolean;
  inDevelopment: boolean;
  devServerUrl?: string;
  preloadPath: string;
  rendererName: string;
  iconPath: string;
  isPackaged: boolean;
  isPackagedE2E: boolean;
  logger: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
  onCreated: (window: BrowserWindow) => void;
  onCloseRequested: (event: Event, mainWindow: BrowserWindow) => void;
  onClosed: () => void;
  onFocus: () => void;
  onAfterCreate: () => void;
  showRendererRecoveryDialog?: (options: MessageBoxOptions) => Promise<{ response: number }>;
  closeApplication?: () => void;
  getLanguage: () => string;
}): Promise<BrowserWindow> {
  if (currentWindow && !currentWindow.isDestroyed()) {
    focusExistingMainWindow(currentWindow, startHidden);
    return currentWindow;
  }

  logger.info('createWindow: start');
  logger.info(`createWindow: preload path: ${preloadPath}`);
  logger.info('createWindow: attempting to create BrowserWindow');

  const webPreferences = {
    devTools: inDevelopment,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    sandbox: !inDevelopment,
    preload: preloadPath,
  };

  assertPackagedBrowserWindowSecurity({
    inDevelopment,
    isPackaged,
    isPackagedE2E,
    webPreferences,
  });

  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 820,
    minHeight: 640,
    show: !startHidden,
    autoHideMenuBar: true,
    webPreferences,
    icon: iconPath,
  });

  onCreated(mainWindow);
  logger.info('createWindow: BrowserWindow instance created');
  registerRendererResponsivenessDiagnostics(mainWindow.webContents, logger);
  if (showRendererRecoveryDialog && closeApplication) {
    registerRendererRecoveryHandlers({
      mainWindow,
      logger,
      showMessageBox: showRendererRecoveryDialog,
      closeApplication,
      getLanguage,
    });
  }

  if (startHidden) {
    mainWindow.hide();
    logger.info('createWindow: startHidden enabled, window hidden');
  }

  if (inDevelopment && devServerUrl) {
    logger.info(`createWindow: waiting for Vite dev server at ${devServerUrl}`);
    const ready = await waitForViteServer({ url: devServerUrl, logger });
    if (mainWindow.isDestroyed()) {
      logger.warn('createWindow: BrowserWindow destroyed before Vite URL load');
      return mainWindow;
    }

    if (ready) {
      logger.info(`createWindow: loading URL ${devServerUrl}`);
      void mainWindow.loadURL(devServerUrl);
    } else {
      logger.error('createWindow: Failed to connect to Vite server, loading anyway');
      void mainWindow.loadURL(devServerUrl);
    }
  } else {
    logger.info('createWindow: loading file index.html');
    void mainWindow.loadFile(path.join(__dirname, `../renderer/${rendererName}/index.html`));
  }

  onAfterCreate();

  mainWindow.on('close', (event) => {
    onCloseRequested(event, mainWindow);
  });

  mainWindow.on('closed', () => {
    onClosed();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    logger.warn(`Blocked renderer window open attempt: ${url}`);
    return getDeniedWindowOpenHandlerResponse();
  });

  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (
      isAllowedMainWindowNavigation(navigationUrl, {
        devServerUrl,
        isPackaged,
      })
    ) {
      return;
    }

    event.preventDefault();
    logger.warn(`Blocked top-level navigation attempt: ${navigationUrl}`);
  });

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL) => {
      logger.error(
        `Page failed to load: ${errorCode} - ${errorDescription} - URL: ${validatedURL}`,
      );
    },
  );

  mainWindow.webContents.on('did-finish-load', () => {
    logger.info('Page finished loading successfully');
  });

  mainWindow.webContents.on('console-message', (details) => {
    logger.info(`[Renderer Console][${details.level}] line ${details.lineNumber}`);
  });

  mainWindow.on('focus', () => {
    onFocus();
  });

  return mainWindow;
}

export function assertPackagedBrowserWindowSecurity(input: {
  inDevelopment: boolean;
  isPackaged: boolean;
  isPackagedE2E: boolean;
  webPreferences: {
    sandbox: boolean;
    contextIsolation: boolean;
    nodeIntegration: boolean;
  };
}): void {
  if (input.inDevelopment || !input.isPackaged || input.isPackagedE2E) {
    return;
  }

  if (
    input.webPreferences.sandbox !== true ||
    input.webPreferences.contextIsolation !== true ||
    input.webPreferences.nodeIntegration !== false
  ) {
    throw new Error(
      'STARTUP_RELEASE_ASSERTION_FAILED|Packaged builds must keep sandbox enabled, context isolation enabled, and Node integration disabled.',
    );
  }
}
