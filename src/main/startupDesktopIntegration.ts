import type { AppConfig } from '@/types/config';

// A separate X display can inherit the Wayland desktop's bus and tray watcher.
export function isDetachedX11Display(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  return (
    platform === 'linux' &&
    env.XDG_SESSION_TYPE === 'wayland' &&
    !!env.DISPLAY &&
    !env.WAYLAND_DISPLAY &&
    !env.WAYLAND_SOCKET &&
    !!env.DBUS_SESSION_BUS_ADDRESS
  );
}

interface StartupDesktopIntegrationLogger {
  info: (message: string) => void;
}

export function prepareStartupDesktopIntegration(input: {
  config: AppConfig;
  isPackagedE2E: boolean;
  logger: StartupDesktopIntegrationLogger;
  syncAutoStart: (config: AppConfig) => void;
  detectAutoStartLaunch: () => boolean;
}): {
  shouldStartHidden: boolean;
} {
  const { config, isPackagedE2E, logger, syncAutoStart, detectAutoStartLaunch } = input;

  if (isPackagedE2E) {
    logger.info('Skipping desktop integration startup side effects in E2E package');
    return { shouldStartHidden: false };
  }

  syncAutoStart(config);

  const shouldStartHidden = detectAutoStartLaunch() && config.auto_startup;
  if (shouldStartHidden) {
    logger.info('Startup: Auto-start detected, window will start hidden');
  }

  return { shouldStartHidden };
}
