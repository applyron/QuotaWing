import { portableBackup } from './protection/backup';
import { historyStore } from './protection/history';
import { telegram } from './telegram/service';
import { pathToFileURL } from 'node:url';
import { installDesktopSwitch } from './main/desktopSwitch';
import { quotaPublisher, matchesDesktopAccount } from './codex/desktop/publishQuota';
import { setSharedQuotaReader } from './codex/codexAdapter/activeQuotaSync';
import { DesktopAutomation } from './codex/desktop/automation';
import { enSettings } from './localization/resources/en/settings';
import { trSettings } from './localization/resources/tr/settings';
import { sharedDesktop } from './codex/desktop/service';
import {
  app,
  Notification,
  powerMonitor,
  BrowserWindow,
  dialog,
  ipcMain,
  utilityProcess,
} from 'electron';
import path from 'path';
import fs from 'fs';
import { ipcContext } from '@/ipc/context';
import { IPC_CHANNELS } from './constants';
import { logger } from './utils/logger';
import { CodexMonitorService } from './services/CodexMonitorService';
import { startUpdateChecks } from './updates/service';
import { setTrayLanguage, isTrayInitialized, showDesktopNotification } from './ipc/tray/handler';
import { rpcHandler } from './ipc/handler';
import { ipcRequestLifecycle } from './ipc/requestLifecycle';
import { ConfigManager } from './ipc/config/manager';
import { isAutoStartLaunch, syncAutoStart } from './utils/autoStart';

import {
  getQuitIntent,
  markAppQuitIntent,
  shouldHideWindowToTrayOnClose,
} from './utils/quitIntent';
import { openPathOrThrow } from './utils/openPath';
import { ServiceHealthRegistry } from './services/ServiceHealthRegistry';
import { OrpcTransportManager } from './ipc/orpcTransportManager';
import { createOrFocusMainWindow } from './main/createMainWindow';
import {
  handleStartupFatalError,
  initializeCriticalStartupDependencies,
  runCriticalStartupPhase,
  StartupFatalError,
} from './main/startupLifecycle';
import {
  shouldDisableHardwareAcceleration,
  shouldDisableVulkanForWayland,
} from './main/hardwareAcceleration';
import {
  isDetachedX11Display,
  prepareStartupDesktopIntegration,
} from './main/startupDesktopIntegration';
import {
  startCodexAuthFileObserver,
  stopCodexAuthFileObserver,
  shutdownCodexAuthFileObserver,
} from './codex/codexAuthFileObserver';
import {
  notifyCodexExternalProcessObserverFocus,
  setCodexExternalProcessObserverVisible,
  startCodexExternalProcessObserver,
  stopCodexExternalProcessObserver,
  shutdownCodexExternalProcessObserver,
} from './codex/codexExternalProcessObserver';
import {
  CodexLoginSessionService,
  sweepStaleCodexLoginTempDirectories,
} from './codex/codexLoginSessionService';
import { closeCodexStore, initializeCodexStore } from './codex/codexStore/storage';
import { getCodexDbPath } from './utils/paths';
import { CodexService } from './codex/service';
import { CODEX_MONITOR_UPDATE_CHANNEL } from './codex/codexMonitorUpdateEvent';
import { advancePackagedFixtureMonitorSnapshot } from './codex/packagedE2eFixture';
import { getManagerConfigPath, getManagerStorageDir } from './config/managerBrand';
import { registerRemovalPreparationService, RemovalPreparationService } from './removal/service';
import { checkCredentialStorage, removeManagerKeyMaterial } from './utils/security';
import { createFatalProcessHandler } from './main/fatalProcessLifecycle';
import { ManagerStateBackupService } from './main/managerStateBackupService';
import { quiesceRemovalWork } from './main/removalWorkShutdown';
import { resolveMainWindowIconPath } from './main/windowIcon';
const inDevelopment = process.env.NODE_ENV === 'development';
if (process.platform === 'linux') app.setDesktopName('org.quotawing.QuotaWing.desktop');
let disposeDesktop: (() => void) | undefined;
const fixtureNotifications: string[] = [];
let fixtureMenu: Electron.Menu | undefined;
function closeDesktop() {
  historyStore.stop();
  void portableBackup.stop();
  telegram.stop();
  sharedDesktop.automation?.configure();
  sharedDesktop.setEnabled(false);
  disposeDesktop?.();
  disposeDesktop = undefined;
  fixtureMenu = undefined;
}

const isE2E = __QUOTAWING_E2E_BUILD__;
const shouldLogOrpcPackets = process.env.QUOTAWING_DEBUG_ORPC_PACKETS === '1';
const BACKGROUND_STARTUP_DELAY_MS = 4000;

if (isE2E) {
  const e2eRuntimeRoot = path.join(app.getPath('home'), 'quotawing-e2e');
  const e2eUserDataPath = path.join(e2eRuntimeRoot, 'userData');
  const e2eSessionDataPath = path.join(e2eRuntimeRoot, 'sessionData');

  fs.mkdirSync(e2eUserDataPath, { recursive: true });
  fs.mkdirSync(e2eSessionDataPath, { recursive: true });
  app.setPath('userData', e2eUserDataPath);
  app.setPath('sessionData', e2eSessionDataPath);
}

const packetLogPath = path.join(app.getPath('userData'), 'orpc_packets.log');
let packetLogQueue = Promise.resolve();
let acceptingPacketLogs = true;
let startupLoginSweep: Promise<void> = Promise.resolve();
const packagedE2EFatalDialogResponse = async () => ({
  response: 1,
  checkboxChecked: false,
});

function logPacket(data: unknown) {
  if (!shouldLogOrpcPackets || !acceptingPacketLogs) {
    return;
  }

  try {
    const line = `[${new Date().toISOString()}] IPC ${typeof data}\n`;
    packetLogQueue = packetLogQueue
      .catch(() => undefined)
      .then(() => fs.promises.appendFile(packetLogPath, line))
      .catch((error) => {
        if (error instanceof Error) {
          logger.error('Failed to append ORPC packet log', error);
        }
      });
  } catch (e) {
    if (e instanceof Error) {
      logger.error('Failed to append ORPC packet log', e);
    }
  }
}
ipcMain.on(IPC_CHANNELS.CHANGE_LANGUAGE, (event, lang) => {
  if (event.sender !== globalMainWindow?.webContents) return;
  logger.info(`IPC: Received CHANGE_LANGUAGE: ${lang}`);
  setTrayLanguage(lang);
});

if (
  shouldDisableHardwareAcceleration({
    disableGpuEnv: process.env.QUOTAWING_DISABLE_GPU,
    isPackagedE2E: isE2E,
    platform: process.platform,
    waylandDisplay: process.env.WAYLAND_DISPLAY,
  })
) {
  app.disableHardwareAcceleration();
}

if (
  shouldDisableVulkanForWayland({
    platform: process.platform,
    waylandDisplay: process.env.WAYLAND_DISPLAY,
  })
) {
  app.commandLine.appendSwitch('disable-features', 'Vulkan');
}

let globalMainWindow: BrowserWindow | null = null;
const detachedDisplay = isDetachedX11Display(process.platform, process.env);
let shouldStartHidden = false;
let shutdownCleanupStarted = false;
let backgroundServicesStartupHandle: NodeJS.Timeout | null = null;
const orpcTransportManager = new OrpcTransportManager();
let processTerminationRequested = false;
let backupShutdownInProgress = false;
let backupShutdownReady = false;
let backgroundServicesStarted = false;
const managerStateBackupService = new ManagerStateBackupService({
  fork: (workerPath) =>
    utilityProcess.fork(workerPath, [], {
      serviceName: 'QuotaWing Database Backup',
      stdio: 'ignore',
    }),
  workerPath: path.join(__dirname, 'backupWorker.cjs'),
  health: ServiceHealthRegistry,
  logger: {
    info: (message) => logger.info(message),
    warn: (message) => logger.warn(message),
  },
});

function requestProcessTermination(signal: 'SIGINT' | 'SIGTERM'): void {
  if (processTerminationRequested) return;
  processTerminationRequested = true;
  logger.info(`Process ${signal} received; requesting checkpointed application shutdown.`);
  markAppQuitIntent();
  app.quit();
}

process.once('SIGTERM', () => requestProcessTermination('SIGTERM'));
process.once('SIGINT', () => requestProcessTermination('SIGINT'));

function runShutdownCleanup() {
  if (shutdownCleanupStarted) {
    return;
  }

  shutdownCleanupStarted = true;
  logger.info('Application cleanup started');
  managerStateBackupService.forceStop();
  try {
    closeDesktop();
  } catch (error) {
    logger.error('Failed to destroy tray during shutdown cleanup', error);
  }

  try {
    orpcTransportManager.reset('Application shutdown in progress.');
  } catch (error) {
    logger.error('Failed to reset ORPC transport during shutdown cleanup', error);
  }

  try {
    closeCodexStore();
  } catch (error) {
    logger.error('Failed to close Codex account database during shutdown cleanup', error);
  }

  if (backgroundServicesStartupHandle) {
    clearTimeout(backgroundServicesStartupHandle);
    backgroundServicesStartupHandle = null;
  }

  try {
    stopCodexAuthFileObserver();
  } catch (error) {
    logger.error('Failed to stop Codex auth file observer during shutdown cleanup', error);
  }

  try {
    stopCodexExternalProcessObserver();
  } catch (error) {
    logger.error('Failed to stop Codex external process observer during shutdown cleanup', error);
  }
}

function scheduleBackgroundStartupServices(): void {
  if (backgroundServicesStartupHandle) {
    clearTimeout(backgroundServicesStartupHandle);
  }

  backgroundServicesStartupHandle = setTimeout(() => {
    backgroundServicesStartupHandle = null;
    void (async () => {
      try {
        logger.info('Startup: Starting Codex account monitor...');
        CodexMonitorService.start((event) => {
          if (globalMainWindow && !globalMainWindow.isDestroyed()) {
            globalMainWindow.webContents.send(CODEX_MONITOR_UPDATE_CHANNEL, event);
          }
        });
      } catch (error) {
        logger.error('Startup: Failed to initialize delayed background services', error);
      }
    })();
  }, BACKGROUND_STARTUP_DELAY_MS);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    logger.info('Second instance detected, focusing existing window');
    if (app.isReady()) {
      void createWindow({ startHidden: false }).then(() => {
        globalMainWindow?.webContents.send('APP_ALREADY_RUNNING');
      });
      return;
    }
    app.whenReady().then(() => {
      void createWindow({ startHidden: false }).then(() => {
        globalMainWindow?.webContents.send('APP_ALREADY_RUNNING');
      });
    });
  });
}

process.on('exit', (code) => {
  logger.info(`Process exit event triggered with code: ${code}`);
});

process.on('before-exit', (code) => {
  logger.info(`Process before-exit event triggered with code: ${code}`);
});

async function createWindow({ startHidden }: { startHidden: boolean }) {
  const preload = path.join(__dirname, 'preload.cjs');
  const iconPath = resolveMainWindowIconPath({
    inDevelopment,
    cwd: process.cwd(),
    resourcesPath: process.resourcesPath,
  });

  const mainWindow = await createOrFocusMainWindow({
    currentWindow: globalMainWindow,
    startHidden,
    inDevelopment,
    devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
    preloadPath: preload,
    rendererName: MAIN_WINDOW_VITE_NAME,
    iconPath,
    isPackaged: app.isPackaged,
    isPackagedE2E: isE2E,
    logger,
    onCreated: (window) => {
      globalMainWindow = window;
      const url =
        inDevelopment && MAIN_WINDOW_VITE_DEV_SERVER_URL
          ? MAIN_WINDOW_VITE_DEV_SERVER_URL
          : pathToFileURL(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`))
              .href;
      disposeDesktop = installDesktopSwitch(
        window,
        preload,
        url,
        detachedDisplay,
        isE2E
          ? (menu) => {
              fixtureMenu = menu;
            }
          : undefined,
        isE2E && process.env.QUOTAWING_E2E_NATIVE_NOTIFICATIONS !== '1'
          ? (body) => {
              fixtureNotifications.push(body);
            }
          : undefined,
      );
      window.on('show', () => setCodexExternalProcessObserverVisible(true));
      window.on('hide', () => setCodexExternalProcessObserverVisible(false));
      window.webContents.once('did-finish-load', () => {
        if (!isE2E) {
          const databasePath = getCodexDbPath();
          managerStateBackupService.start({
            databasePath,
            managerRoot: path.dirname(databasePath),
          });
        }
      });
      logger.info('createWindow: setting main window in ipcContext');
      ipcContext.setMainWindow(window);
      logger.info('createWindow: setMainWindow done');
    },
    onCloseRequested: (event, mainWindowInstance) => {
      if (isTrayInitialized() && shouldHideWindowToTrayOnClose()) {
        event.preventDefault();
        mainWindowInstance.hide();
        logger.info('Window close intercepted -> Minimized to tray');
        return;
      }
      logger.info(`Window close event triggered (quitIntent=${getQuitIntent()})`);
    },
    onClosed: () => {
      logger.info('Window closed event triggered');
      orpcTransportManager.reset('Main window closed.');
      closeDesktop();
      globalMainWindow = null;
    },
    onFocus: () => {
      if (isE2E) {
        return;
      }

      notifyCodexExternalProcessObserverFocus();
      CodexMonitorService.handleAppFocus();
    },
    onAfterCreate: () => {
      logger.info('Window created');
    },
    showRendererRecoveryDialog: (options) => dialog.showMessageBox(options),
    getLanguage: () => ConfigManager.getCachedConfigOrLoad().language,
    closeApplication: () => {
      markAppQuitIntent();
      app.quit();
    },
  });

  return mainWindow;
}

app.on('child-process-gone', (_event, details) => {
  logger.error('Child process gone:', details);
});

app.on('before-quit', (event) => {
  markAppQuitIntent();
  logger.info(`App before-quit event triggered - quitIntent=${getQuitIntent()}`);
  if (backupShutdownInProgress) {
    event.preventDefault();
    return;
  }
  if (backupShutdownReady || (!managerStateBackupService.isRunning() && !portableBackup.busy())) {
    return;
  }

  event.preventDefault();
  backupShutdownInProgress = true;
  void Promise.allSettled([
    portableBackup.stop(),
    managerStateBackupService.shutdown(5_000),
  ]).finally(() => {
    backupShutdownReady = true;
    backupShutdownInProgress = false;
    app.quit();
  });
});

// File transports write asynchronously. Let the final cleanup record drain
// before Electron terminates, without letting a stalled disk trap the user.
app.once('will-quit', (event) => {
  event.preventDefault();
  logger.info(`App will quit event triggered - quitIntent=${getQuitIntent()}`);
  runShutdownCleanup();
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    app.quit();
  };
  const deadline = setTimeout(finish, 1500);
  void logger.close().then(finish, finish);
});

async function setupORPC() {
  ipcMain.on(IPC_CHANNELS.START_ORPC_SERVER, (event) => {
    if (event.sender !== globalMainWindow?.webContents) return;
    logger.info('IPC: Received START_ORPC_SERVER');
    const [port] = event.ports;
    try {
      const outcome = orpcTransportManager.attach({
        senderId: event.sender.id,
        port,
        upgrade: (attachedPort) => {
          rpcHandler.upgrade(attachedPort);
        },
        onMessage: shouldLogOrpcPackets
          ? (data) => {
              logPacket(data);
            }
          : undefined,
      });
      event.sender.once('destroyed', () => {
        orpcTransportManager.releaseForSender(event.sender.id, 'Renderer webContents destroyed.');
      });
      logger.info(`IPC: rpcHandler upgraded successfully (${outcome})`);
    } catch (error) {
      logger.error('IPC: Failed to upgrade rpcHandler', error);
    }
  });
}

const handleFatalProcessError = createFatalProcessHandler({
  logger: { error: (message) => logger.error(message) },
  runShutdownCleanup,
  exit: (code) => app.exit(code),
});

process.on('uncaughtException', (error) => {
  void handleFatalProcessError('uncaughtException', error);
});

process.on('unhandledRejection', (reason) => {
  void handleFatalProcessError('unhandledRejection', reason);
});

app
  .whenReady()
  .then(() =>
    runCriticalStartupPhase({
      initializeCriticalDependencies: () => {
        return initializeCriticalStartupDependencies({
          logger,
          initCodexStore: initializeCodexStore,
        });
      },
      continueStartup: async () => {
        logger.info('Step: Load Config');
        const config = ConfigManager.loadConfig();
        logger.info('Step: Check credential storage');
        await checkCredentialStorage().catch((error) => {
          logger.warn(
            'Startup: Credential storage is unavailable; secret operations are locked',
            error,
          );
        });
        historyStore.start();
        await CodexService.initializeAccountSwitchState();
        shouldStartHidden =
          !detachedDisplay &&
          prepareStartupDesktopIntegration({
            config,
            isPackagedE2E: isE2E,
            logger,
            syncAutoStart,
            detectAutoStartLaunch: () => isAutoStartLaunch(),
          }).shouldStartHidden;

        logger.info('Step: setupORPC');
        await setupORPC();

        logger.info('Step: createWindow');
        await createWindow({ startHidden: shouldStartHidden });

        if (isE2E) {
          if (__QUOTAWING_E2E_BUILD__ && process.env.QUOTAWING_E2E_RESILIENCE === '1') {
            const { installScenario } = await import('./tests/acceptance/packaged/scenario');
            await installScenario();
          }
          // Playwright calls this in the main process. No socket or renderer bridge is needed.
          Object.assign(app, {
            getFixtureNotifications() {
              return fixtureNotifications;
            },
            getFixtureTray() {
              return fixtureMenu;
            },
            refreshFixtureMonitor() {
              const update = advancePackagedFixtureMonitorSnapshot();
              globalMainWindow?.webContents.send(CODEX_MONITOR_UPDATE_CHANNEL, update.event);
              return update.remainingPercent;
            },
          });
        }

        // Initialize background services.
        try {
          if (isE2E) {
            logger.info('Skipping background startup services in E2E package');
            ServiceHealthRegistry.markIdle('codex_monitor', 'Disabled during packaged E2E run.');
          } else {
            if (['linux', 'win32'].includes(process.platform)) {
              sharedDesktop.onQuota = quotaPublisher(() => {
                if (globalMainWindow && !globalMainWindow.isDestroyed())
                  globalMainWindow.webContents.send(CODEX_MONITOR_UPDATE_CHANNEL, {
                    outcome: 'refreshed',
                    occurredAt: Date.now(),
                  });
              });
              setSharedQuotaReader((account) =>
                sharedDesktop.hasRecentQuota((scope) => matchesDesktopAccount(scope, account)),
              );
              sharedDesktop.onRecovered = (change) => telegram.recovered(change);
              sharedDesktop.automation = new DesktopAutomation(sharedDesktop, (state) => {
                if (globalMainWindow && !globalMainWindow.isDestroyed())
                  globalMainWindow.webContents.send(CODEX_MONITOR_UPDATE_CHANNEL, {
                    outcome: 'refreshed',
                    occurredAt: Date.now(),
                  });
                const strings =
                  ConfigManager.getCachedConfig()?.language === 'en' ? enSettings : trSettings;
                try {
                  if (!detachedDisplay && Notification.isSupported())
                    new Notification({
                      title: app.name,
                      body: strings.settings.recovery.status[state],
                    }).show();
                } catch {
                  logger.warn('Desktop recovery notification unavailable');
                }
              });
              sharedDesktop.automation.configure(
                config.shared_desktop ? config.automation : undefined,
              );
              if (app.isPackaged && !detachedDisplay && config.shared_desktop)
                sharedDesktop.configureLaunchers(true);
              sharedDesktop.setEnabled(config.shared_desktop === true);
              portableBackup.start();
              if (app.isPackaged && !detachedDisplay) {
                startUpdateChecks(
                  () =>
                    !!globalMainWindow &&
                    !globalMainWindow.isDestroyed() &&
                    !globalMainWindow.isVisible(),
                  (version) => {
                    const strings =
                      ConfigManager.getCachedConfig()?.language === 'en' ? enSettings : trSettings;
                    showDesktopNotification(
                      strings.settings.update.notification.replace('{{version}}', version),
                      () => {
                        if (!globalMainWindow || globalMainWindow.isDestroyed()) return;
                        globalMainWindow.show();
                        globalMainWindow.focus();
                      },
                    );
                  },
                );
              }
              void telegram.start();
              powerMonitor.on('resume', () => {
                const connected = sharedDesktop.summary().state === 'connected';
                sharedDesktop.resume();
                if (!connected) void CodexMonitorService.poll(false);
              });
            }
            startCodexAuthFileObserver();
            startCodexExternalProcessObserver({
              visible: globalMainWindow?.isVisible() ?? false,
            });
            startupLoginSweep = sweepStaleCodexLoginTempDirectories().catch((error) =>
              logger.warn('Failed to sweep stale Codex login temp directories', error),
            );
          }
          if (!isE2E) {
            logger.info(`Startup: Scheduling Codex monitor after ${BACKGROUND_STARTUP_DELAY_MS}ms`);
            scheduleBackgroundStartupServices();
            backgroundServicesStarted = true;
          }
        } catch (e) {
          logger.error('Startup: Failed to initialize services', e);
        }

        const serviceIds = ServiceHealthRegistry.getSummary().services.map(({ id }) => id);
        logger.info(
          `Startup complete pid=${process.pid} tray=${isTrayInitialized()} background=${backgroundServicesStarted} services=${serviceIds.join(',')}`,
        );

        registerRemovalPreparationService(
          new RemovalPreparationService({
            quiesceWork: () =>
              quiesceRemovalWork({
                closeRequestAdmission: () => {
                  closeDesktop();
                  ipcRequestLifecycle.closeAdmission();
                  acceptingPacketLogs = false;
                },
                cancelBackgroundStartup: () => {
                  if (backgroundServicesStartupHandle) {
                    clearTimeout(backgroundServicesStartupHandle);
                    backgroundServicesStartupHandle = null;
                  }
                },
                stopWriters: [
                  () => CodexMonitorService.shutdown(),
                  shutdownCodexAuthFileObserver,
                  shutdownCodexExternalProcessObserver,
                  () => CodexLoginSessionService.shutdown(),
                  () => portableBackup.stop(),
                  () => managerStateBackupService.shutdown(),
                  () => startupLoginSweep,
                ],
                drainRequests: () => ipcRequestLifecycle.drain(),
                drainPacketLogs: () => packetLogQueue,
              }),
            disableAutoStart: async () => {
              const nextConfig = {
                ...ConfigManager.getCachedConfigOrLoad(),
                auto_startup: false,
              };
              if (!isE2E && app.isPackaged) sharedDesktop.configureLaunchers(false);
              syncAutoStart(nextConfig, { throwOnError: true });
              await ConfigManager.saveConfig(nextConfig);
            },
            removeManagerCredentials: removeManagerKeyMaterial,
            closeDatabase: closeCodexStore,
            closeLogs: () => logger.close(),
            dataPaths: [
              getManagerStorageDir(),
              path.dirname(getManagerConfigPath('gui_config.json')),
              app.getPath('userData'),
              app.getPath('sessionData'),
            ],
            scheduleQuit: (mode) => {
              setImmediate(() => {
                markAppQuitIntent();
                if (mode === 'delete_all') {
                  app.exit(0);
                } else {
                  app.quit();
                }
              });
            },
          }),
        );
      },
      onFatalError: (error) =>
        handleStartupFatalError({
          error,
          logger,
          runShutdownCleanup,
          showMessageBox: isE2E
            ? packagedE2EFatalDialogResponse
            : dialog.showMessageBox.bind(dialog),
          openPath: openPathOrThrow,
          getLogDir: getManagerStorageDir,
          exit: (code) => app.exit(code),
        }),
    }),
  )
  .catch((error) => {
    if (error instanceof Error && error.message.startsWith('STARTUP_RELEASE_ASSERTION_FAILED|')) {
      const [, userMessage = error.message] = error.message.split('|');
      return handleStartupFatalError({
        error: new StartupFatalError('STARTUP_RELEASE_ASSERTION_FAILED', userMessage, error),
        logger,
        runShutdownCleanup,
        showMessageBox: isE2E ? packagedE2EFatalDialogResponse : dialog.showMessageBox.bind(dialog),
        openPath: openPathOrThrow,
        getLogDir: getManagerStorageDir,
        exit: (code) => app.exit(code),
      });
    }

    logger.error('Failed to start application:', error);
    return handleStartupFatalError({
      error: new StartupFatalError(
        'STARTUP_UNEXPECTED_FAILURE',
        error instanceof Error ? error.message : 'Unexpected startup failure.',
        error,
      ),
      logger,
      runShutdownCleanup,
      showMessageBox: isE2E ? packagedE2EFatalDialogResponse : dialog.showMessageBox.bind(dialog),
      openPath: openPathOrThrow,
      getLogDir: getManagerStorageDir,
      exit: (code) => app.exit(code),
    });
  });

//osX only
app.on('window-all-closed', () => {
  logger.info('Window all closed event triggered');
  app.quit();
  // Keep app running for tray
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow({ startHidden: false });
  }
});
//osX only ends
