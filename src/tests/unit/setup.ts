import { vi } from 'vitest';

if (typeof window !== 'undefined') {
  await import('@testing-library/jest-dom/vitest');
  const defaultElectronBridge: ElectronBridge = {
    privacy: vi.fn(async () => false),
    onPrivacy: vi.fn(() => vi.fn()),
    notifyAccounts: vi.fn(),
    publishDesktop: vi.fn(),
    onDesktopCommand: vi.fn(() => vi.fn()),
    quickShortcutAvailable: vi.fn(async () => true),
    startOrpcServer: vi.fn(),
    getOrpcClientPort: vi.fn(() => ({
      postMessage: vi.fn(),
      start: vi.fn(),
      setOnMessage: vi.fn(),
    })),
    onAppAlreadyRunning: vi.fn(() => vi.fn()),
    onOpenCodexLogin: vi.fn(() => vi.fn()),
    onCodexMonitorUpdate: vi.fn(() => vi.fn()),
    changeLanguage: vi.fn(),
  };

  Object.defineProperty(window, 'electron', {
    configurable: true,
    writable: true,
    value: defaultElectronBridge,
  });
}
