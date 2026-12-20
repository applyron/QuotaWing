import { contextBridge, ipcRenderer } from 'electron';
import { DESKTOP_IPC, type QuickSwitchBridge, type DesktopCommand } from './codex/desktopSwitch';
import { IPC_CHANNELS } from './constants';
import {
  CODEX_MONITOR_UPDATE_CHANNEL,
  CodexMonitorUpdateEventSchema,
} from './codex/codexMonitorUpdateEvent';

// Some Linux window managers leave document.visibilityState visible on hide.
let nativeHidden = false;
function syncMotion() {
  document.documentElement?.toggleAttribute('data-hidden', nativeHidden || document.hidden);
}
ipcRenderer.on(DESKTOP_IPC.hidden, (_event, hidden: unknown) => {
  nativeHidden = hidden === true;
  syncMotion();
});
document.addEventListener('visibilitychange', syncMotion);
document.addEventListener('DOMContentLoaded', syncMotion, { once: true });

let orpcClientPort: MessagePort | null = null;
let orpcClientMessageHandler: ((data: unknown) => void) | null = null;

function bindOrpcClientPort(port: MessagePort): void {
  orpcClientPort = port;
  orpcClientPort.onmessage = (event) => {
    orpcClientMessageHandler?.(event.data);
  };
}

function createOrpcClientBridge(): OrpcClientPortBridge {
  return {
    postMessage: (message: string) => {
      if (!orpcClientPort) {
        throw new Error('ORPC client port is not initialized.');
      }
      orpcClientPort.postMessage(message);
    },
    start: () => {
      if (!orpcClientPort) {
        throw new Error('ORPC client port is not initialized.');
      }
      orpcClientPort.start();
    },
    setOnMessage: (handler) => {
      orpcClientMessageHandler = handler;
    },
  };
}

const electronBridge: ElectronBridge = {
  privacy: (toggle) => ipcRenderer.invoke(DESKTOP_IPC.privacy, toggle),
  onPrivacy: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, enabled: boolean) => callback(enabled);
    ipcRenderer.on(DESKTOP_IPC.privacy, listener);
    return () => ipcRenderer.off(DESKTOP_IPC.privacy, listener);
  },
  notifyAccounts: (counts) => ipcRenderer.send(DESKTOP_IPC.notify, counts),
  publishDesktop: (snapshot) => ipcRenderer.send(DESKTOP_IPC.snapshot, snapshot),
  quickShortcutAvailable: () => ipcRenderer.invoke(DESKTOP_IPC.shortcut),
  onDesktopCommand: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      serial: number,
      command: DesktopCommand,
    ) => {
      void callback(command).then(
        (ok) => ipcRenderer.send(DESKTOP_IPC.result, serial, ok),
        () => ipcRenderer.send(DESKTOP_IPC.result, serial, false),
      );
    };
    ipcRenderer.on(DESKTOP_IPC.command, handler);
    return () => ipcRenderer.off(DESKTOP_IPC.command, handler);
  },
  startOrpcServer: () => {
    const channel = new MessageChannel();
    bindOrpcClientPort(channel.port2);
    ipcRenderer.postMessage(IPC_CHANNELS.START_ORPC_SERVER, null, [channel.port1]);
  },
  getOrpcClientPort: createOrpcClientBridge,
  onAppAlreadyRunning: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('APP_ALREADY_RUNNING', handler);
    return () => ipcRenderer.off('APP_ALREADY_RUNNING', handler);
  },
  onOpenCodexLogin: (callback) => {
    const handler = () => callback();
    ipcRenderer.on(IPC_CHANNELS.OPEN_CODEX_LOGIN, handler);
    return () => ipcRenderer.off(IPC_CHANNELS.OPEN_CODEX_LOGIN, handler);
  },
  onCodexMonitorUpdate: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const parsed = CodexMonitorUpdateEventSchema.safeParse(payload);
      if (parsed.success) {
        callback(parsed.data);
      }
    };
    ipcRenderer.on(CODEX_MONITOR_UPDATE_CHANNEL, handler);
    return () => ipcRenderer.off(CODEX_MONITOR_UPDATE_CHANNEL, handler);
  },
  changeLanguage: (language) => {
    ipcRenderer.send(IPC_CHANNELS.CHANGE_LANGUAGE, language);
  },
};

if (process.argv.includes('--codex-quick-switch')) {
  const bridge: QuickSwitchBridge = {
    listen(callback) {
      const listener = (_event: Electron.IpcRendererEvent, data: Parameters<typeof callback>[0]) =>
        callback(data);
      ipcRenderer.on(DESKTOP_IPC.picker, listener);
      ipcRenderer.send(DESKTOP_IPC.action, { kind: 'ready' });
      return () => ipcRenderer.off(DESKTOP_IPC.picker, listener);
    },
    send: (action) => ipcRenderer.send(DESKTOP_IPC.action, action),
  };
  contextBridge.exposeInMainWorld('quickSwitch', bridge);
} else {
  contextBridge.exposeInMainWorld('electron', electronBridge);
}
