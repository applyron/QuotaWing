interface LoginItemApp {
  getName(): string;
  getLoginItemSettings(): { openAtLogin: boolean; wasOpenedAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean; path: string; args: string[] }): void;
}

export interface PlatformAdapterContext {
  app: LoginItemApp;
  executablePath: string;
  argv: readonly string[];
  environment: NodeJS.ProcessEnv;
  homeDirectory: string;
}

export interface PlatformAdapter {
  platform: 'linux' | 'win32';
  credentialStore: 'secret-service' | 'credential-manager';
  traySupported: true;
  isAutoStartLaunch(context: PlatformAdapterContext): boolean;
  syncAutoStart(enabled: boolean, context: PlatformAdapterContext): void;
  smokeCredentialStore(probe: () => Promise<void>): Promise<void>;
}
