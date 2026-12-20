import { globalShortcut, ipcMain, type BrowserWindow, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DESKTOP_IPC, PRIVACY_SHORTCUT } from '../codex/desktopSwitch';
import { getManagerStorageDir } from '../config/managerBrand';
import { telegram } from '../telegram/service';
import { portableBackup } from '../protection/backup';

export function installPrivacy(owner: BrowserWindow, localOnly: boolean, render: () => void) {
  const flag = path.join(getManagerStorageDir(), 'privacy.enabled');
  let enabled = fs.existsSync(flag);
  let global = false;
  telegram.privacy(enabled);
  const toggle = () => {
    if (owner.isDestroyed()) return;
    // Fail closed on an unwritable profile, including when leaving private mode.
    try {
      if (enabled) fs.rmSync(flag, { force: true });
      else fs.writeFileSync(flag, '1', { flag: 'wx', mode: 0o600 });
      enabled = !enabled;
    } catch {
      enabled = true;
    }
    if (enabled) portableBackup.clearPreview();
    telegram.privacy(enabled);
    owner.webContents.send(DESKTOP_IPC.privacy, enabled);
    render();
  };
  let lastPress = 0;
  const shortcut = () => {
    const now = Date.now();
    if (now - lastPress > 600) toggle();
    lastPress = now;
  };
  if (!localOnly) {
    try {
      global = globalShortcut.register(PRIVACY_SHORTCUT, shortcut);
    } catch {
      global = false;
    }
  }
  function local(event: Electron.Event, input: Electron.Input) {
    if (
      input.type === 'keyDown' &&
      input.control &&
      input.shift &&
      !input.alt &&
      !input.meta &&
      input.key === 'F9'
    ) {
      event.preventDefault();
      if (!input.isAutoRepeat) shortcut();
    }
  }
  const bind = (contents: WebContents) => {
    if (!global) contents.on('before-input-event', local);
  };

  ipcMain.handle(DESKTOP_IPC.privacy, (event, change: unknown) => {
    if (event.sender !== owner.webContents || event.senderFrame !== event.sender.mainFrame)
      return true;
    if (change === true) toggle();
    if (change === 'key' && !global) shortcut();
    return enabled;
  });
  return {
    bind,
    active: () => enabled,
    dispose() {
      if (global) globalShortcut.unregister(PRIVACY_SHORTCUT);

      ipcMain.removeHandler(DESKTOP_IPC.privacy);
    },
  };
}
