import { installPrivacy } from './privacy';
import { maskedSnapshot } from '../codex/desktopSwitch';
import { sharedDesktop } from '../codex/desktop/service';
import {
  BrowserWindow,
  screen,
  globalShortcut,
  ipcMain,
  type IpcMainEvent,
  type Menu,
} from 'electron';
import {
  availableTarget,
  DESKTOP_IPC,
  DesktopSnapshotSchema,
  PickerActionSchema,
  QUICK_SHORTCUT,
  type DesktopCommand,
  type DesktopSnapshot,
  type PickerView,
} from '../codex/desktopSwitch';
import { notificationSchema } from '../codex/accountNotifications';
import { showAccountNotification } from '../ipc/tray/handler';
import { flushTrayMenu, initTray, updateTrayMenu, destroyTray } from '../ipc/tray/handler';
import { logger } from '../utils/logger';

export function installDesktopSwitch(
  owner: BrowserWindow,
  preload: string,
  url: string,
  detachedDisplay: boolean,
  onMenu?: (menu: Menu) => void,
  onNotification?: (body: string) => void,
) {
  const contents = owner.webContents;
  const sendVisibility = () => {
    if (!owner.isDestroyed() && !contents.isDestroyed())
      contents.send(DESKTOP_IPC.hidden, !owner.isVisible() || owner.isMinimized());
  };
  owner.on('show', sendVisibility);
  owner.on('hide', sendVisibility);
  owner.on('minimize', sendVisibility);
  owner.on('restore', sendVisibility);
  contents.on('dom-ready', sendVisibility);
  const stopVisibility = () => {
    owner.off('show', sendVisibility);
    owner.off('hide', sendVisibility);
    owner.off('minimize', sendVisibility);
    owner.off('restore', sendVisibility);
    contents.off('dom-ready', sendVisibility);
  };
  const privacy = installPrivacy(owner, detachedDisplay || !!onMenu, () => {
    if (!detachedDisplay) {
      render();
      flushTrayMenu();
    }
  });
  if (detachedDisplay) {
    ipcMain.handle(DESKTOP_IPC.shortcut, () => false);
    return () => {
      stopVisibility();
      privacy.dispose();
      ipcMain.removeHandler(DESKTOP_IPC.shortcut);
    };
  }
  let snapshot: DesktopSnapshot | null = null;
  let picker: BrowserWindow | null = null;
  let previous: BrowserWindow | null = null;
  let ready = false;
  let target: string | null = null;
  let failed = false;
  let refreshFailed = false;
  let serial = 0;
  let pending: { serial: number; kind: 'refresh' | 'activate' } | null = null;
  let shortcut = false;

  const projected = () => (snapshot && privacy.active() ? maskedSnapshot(snapshot) : snapshot);
  function render() {
    updateTrayMenu(snapshot?.language);
    renderPicker();
  }
  let waiting = 0;
  function renderPicker() {
    if (snapshot && picker && ready) {
      waiting = sharedDesktop.waitingCount();
      picker.webContents.send(DESKTOP_IPC.picker, {
        snapshot: projected()!,
        target,
        working: !!pending,
        failed,
        waiting,
        refreshFailed,
      } satisfies PickerView);
    }
  }
  function accounts() {
    previous = null;
    picker?.destroy();
    if (owner.isMinimized()) owner.restore();
    owner.show();
    owner.focus();
    owner.webContents.send(DESKTOP_IPC.command, 0, { kind: 'accounts' } satisfies DesktopCommand);
  }
  function pick(id?: string) {
    if (!snapshot || (id && !availableTarget(snapshot, id))) return;
    if (picker) {
      if (ready) picker.focus();
      return;
    }
    previous = BrowserWindow.getFocusedWindow();
    target = id ?? null;
    failed = false;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(482, area.width);
    const height = Math.min(536, area.height);
    const win = new BrowserWindow({
      width,
      height,
      x: area.x + Math.floor((area.width - width) / 2),
      y: area.y + Math.floor((area.height - height) / 2),
      show: false,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: snapshot.dark ? '#121519' : '#ffffff',
      webPreferences: {
        preload,
        partition: 'quick-switch',
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        additionalArguments: ['--codex-quick-switch'],
      },
    });
    picker = win;
    privacy.bind(win.webContents);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    const watch = setInterval(() => {
      if (ready && win === picker && sharedDesktop.waitingCount() !== waiting) renderPicker();
    }, 2000);
    win.once('closed', () => {
      clearInterval(watch);
      picker = null;
      ready = false;
      if (previous && !previous.isDestroyed() && previous.isVisible()) previous.focus();
      previous = null;
    });
    win.webContents.once('render-process-gone', () => {
      if (win === picker) accounts();
    });
    void win.loadURL(url).catch(() => {
      if (win === picker) accounts();
    });
  }
  // This is only a dispatch guard. The main renderer owns the durable transaction
  // and the same activation controller as the dashboard and accounts page.
  function request(command: Exclude<DesktopCommand, { kind: 'accounts' }>) {
    if (pending || !snapshot) return;
    if (command.kind === 'refresh') {
      if (!snapshot.refreshAllowed) return;
      refreshFailed = false;
    } else if (!availableTarget(snapshot, command.id)) {
      failed = true;
      render();
      return;
    }
    pending = { serial: ++serial, kind: command.kind };
    owner.webContents.send(DESKTOP_IPC.command, serial, command);
    render();
  }
  function onNotify(event: IpcMainEvent, raw: unknown) {
    if (
      !snapshot ||
      event.sender !== owner.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      return;
    const data = notificationSchema.safeParse(raw).data;
    if (data) showAccountNotification(data, snapshot.language, accounts, onNotification);
  }
  function onSnapshot(event: IpcMainEvent, raw: unknown) {
    if (event.sender !== owner.webContents || event.senderFrame !== event.sender.mainFrame) return;
    const result = DesktopSnapshotSchema.safeParse(raw);
    if (!result.success || JSON.stringify(result.data) === JSON.stringify(snapshot)) return;
    snapshot = result.data;
    render();
  }
  function onAction(event: IpcMainEvent, raw: unknown) {
    if (
      !picker ||
      event.sender !== picker.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      return;
    const action = PickerActionSchema.safeParse(raw).data;
    if (!action) return;
    switch (action.kind) {
      case 'ready':
        ready = true;
        render();
        picker.show();
        picker.focus();
        break;
      case 'refresh':
        if (ready && !target) request(action);
        break;
      case 'cancel':
        if (pending?.kind !== 'activate') picker.destroy();
        break;
      case 'accounts':
        accounts();
        break;
      case 'activate':
        if (ready && !failed && (!target || target === action.id)) request(action);
        break;
    }
  }
  function onResult(event: IpcMainEvent, id: unknown, ok: unknown) {
    if (
      event.sender !== owner.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !pending ||
      pending.serial !== id
    )
      return;
    const kind = pending.kind;
    pending = null;
    if (kind === 'refresh') refreshFailed = ok !== true;
    else if (ok === true) picker?.destroy();
    else {
      failed = true;
      if (!picker) accounts();
    }
    render();
  }
  function reset() {
    snapshot = null;
    pending = null;
    previous = null;
    picker?.destroy();
    render();
  }
  try {
    shortcut =
      !globalShortcut.isRegistered(QUICK_SHORTCUT) &&
      globalShortcut.register(QUICK_SHORTCUT, () => pick());
  } catch {
    logger.warn('Global quick switch shortcut unavailable');
  }
  ipcMain.handle(DESKTOP_IPC.shortcut, (event) => event.sender === owner.webContents && shortcut);
  ipcMain.on(DESKTOP_IPC.notify, onNotify);
  ipcMain.on(DESKTOP_IPC.snapshot, onSnapshot);
  ipcMain.on(DESKTOP_IPC.action, onAction);
  ipcMain.on(DESKTOP_IPC.result, onResult);
  contents.on('did-start-loading', reset);
  contents.on('render-process-gone', reset);
  initTray(
    owner,
    () => ({
      snapshot: projected(),
      privateMode: privacy.active(),
      shortcut,
      working: !!pending,
      refreshFailed,
    }),
    { pick, accounts, refresh: () => request({ kind: 'refresh' }) },
    onMenu,
  );
  return () => {
    stopVisibility();
    privacy.dispose();
    previous = null;
    picker?.destroy();
    contents.off('did-start-loading', reset);
    contents.off('render-process-gone', reset);
    ipcMain.removeHandler(DESKTOP_IPC.shortcut);
    ipcMain.off(DESKTOP_IPC.notify, onNotify);
    ipcMain.off(DESKTOP_IPC.snapshot, onSnapshot);
    ipcMain.off(DESKTOP_IPC.action, onAction);
    ipcMain.off(DESKTOP_IPC.result, onResult);
    if (shortcut) globalShortcut.unregister(QUICK_SHORTCUT);
    destroyTray();
  };
}
