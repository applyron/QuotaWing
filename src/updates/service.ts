import { app, dialog } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { portableBackup } from '../protection/backup';
import {
  CODEX_AUTH_OPERATION_LOCK_TIMEOUT,
  runWithCodexAuthOperationLock,
} from '../codex/codexAuthOperationLock';
import { CODEX_SWITCH_LOCK_TIMEOUT, runWithCodexSwitchLock } from '../codex/codexSwitchLock';
import { readPendingCodexActivation } from '../codex/codexAdapter/pendingActivation';
import { sharedDesktop } from '../codex/desktop/service';
import { ConfigManager } from '../ipc/config/manager';
import { getRemovalPreparationService } from '../removal/service';
import type { UpdateCommand, UpdateView } from '../types/update';
import { getQuitIntent, markUpdateInstallQuitIntent } from '../utils/quitIntent';
import { openPathOrThrow } from '../utils/openPath';
import { latestRelease, downloadPackage, verifyPackage, type Release } from './release';
import { replacePortable } from './portable';

let view: UpdateView = { state: 'idle' };
let offer: Release | null = null;
let transfer: AbortController | undefined;
let downloaded: string | undefined;

const mode = () => ConfigManager.getCachedConfigOrLoad().updates ?? 'notify';
let inTray = () => false;
let notify: (version: string) => void = () => {};
let notified = '';
let nextCheck = 0;
const interval = 6 * 60 * 60_000;

export function startUpdateChecks(hidden: () => boolean, announce: (version: string) => void) {
  inTray = hidden;
  notify = announce;
  let previous = mode();
  const timer = setInterval(() => {
    const preference = mode();
    if (preference !== previous) {
      previous = preference;
      nextCheck = 0;
    }
    if (preference === 'off') return;
    if (preference === 'auto' && inTray() && (view.state === 'ready' || view.state === 'busy')) {
      if (!blocked(true)) beginInstall(true);
    } else if (Date.now() >= nextCheck) {
      controlUpdate('check');
    }
  }, 30000);
  timer.unref();
  app.once('will-quit', () => clearInterval(timer));
}

async function check() {
  nextCheck = Date.now() + interval;
  if (
    !app.isPackaged ||
    __QUOTAWING_E2E_BUILD__ ||
    process.arch !== 'x64' ||
    !['linux', 'win32'].includes(process.platform)
  ) {
    view = { state: 'unsupported' };
    return;
  }
  const kind =
    process.platform === 'win32'
      ? 'exe'
      : process.execPath === '/opt/quotawing/quotawing'
        ? 'deb'
        : 'zip';
  offer = await latestRelease(app.getVersion(), kind);
  view = offer ? { state: 'available', version: offer.version } : { state: 'current' };
  if (!offer || mode() === 'off') return;
  if (notified !== offer.version) {
    notified = offer.version;
    notify(offer.version);
  }
  if (mode() === 'auto') controlUpdate('download');
}

async function download(asset: Release, controller: AbortController) {
  const folder = await mkdtemp(path.join(app.getPath('temp'), 'quotawing-update-'));
  const file = path.join(folder, asset.name);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60_000)]);
  try {
    await downloadPackage(asset, file, signal, (percent) => {
      view = { state: 'downloading', version: asset.version, percent };
    });
    signal.throwIfAborted();
    downloaded = file;
    view = { state: 'ready', version: asset.version };
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    if (!controller.signal.aborted) throw error;
    view = { state: 'available', version: asset.version };
  } finally {
    transfer = undefined;
  }
}

function blocked(automatic: boolean) {
  const { active, waiting, automation, state } = sharedDesktop.summary();
  return (
    getQuitIntent() !== 'none' ||
    portableBackup.busy() ||
    getRemovalPreparationService().getStatus().state !== 'idle' ||
    (automatic && (active > 0 || waiting > 0)) ||
    state === 'checking' ||
    state === 'starting' ||
    state === 'unverified' ||
    automation?.state === 'switching' ||
    automation?.state === 'recovering'
  );
}

async function install(asset: Release, file: string, automatic: boolean) {
  if (!automatic) {
    const tr = ConfigManager.getCachedConfigOrLoad().language === 'tr';
    const confirm = await dialog.showMessageBox({
      type: 'question',
      title: 'QuotaWing',
      defaultId: 1,
      cancelId: 1,
      message: tr
        ? 'QuotaWing ' + asset.version + ' kurulsun mu?'
        : 'Install QuotaWing ' + asset.version + '?',
      detail:
        asset.kind === 'zip'
          ? tr
            ? 'Uygulama yeniden açılacak. Önceki kurulum aynı üst klasörde saklanacak.'
            : 'The app will restart. The previous installation will stay in the same parent folder.'
          : tr
            ? 'Sistem yükleyicisi açılacak. Kurulumu tamamlayıp QuotaWing’i yeniden açın.'
            : 'Complete the update in the installer and reopen QuotaWing.',
      buttons: tr ? ['Güncelle', 'Vazgeç'] : ['Update', 'Cancel'],
    });
    if (confirm.response !== 0) {
      view = { state: 'ready', version: asset.version };
      return;
    }
  }
  // Returning from the confirmation dialog can trigger an account refresh.
  // Queue a confirmed install with the normal bounded account lock waits.
  // Background installs can yield quickly and retry on the next scheduler tick.
  if (!automatic) view = { state: 'waitingForAccount', version: asset.version };
  const options = automatic ? { acquireTimeoutMs: 1000 } : undefined;
  await runWithCodexAuthOperationLock(
    () =>
      runWithCodexSwitchLock(async () => {
        view = { state: 'installing', version: asset.version };
        // The file may have changed while the install was queued.
        await verifyPackage(asset, file);
        const canInstall = () =>
          !blocked(automatic) && (!automatic || (mode() === 'auto' && inTray()));
        if ((await readPendingCodexActivation()) || !canInstall()) {
          view = { state: 'busy', version: asset.version };
          return;
        }
        if (asset.kind === 'zip') {
          const executable = process.execPath;
          const installed = await replacePortable(
            path.dirname(executable),
            file,
            () => app.relaunch({ execPath: executable, args: [] }),
            canInstall,
          );
          if (!installed) {
            view = { state: 'busy', version: asset.version };
            return;
          }
          await rm(path.dirname(file), { force: true, recursive: true }).catch(() => {});
        } else if (asset.kind === 'exe') {
          // Electron starts the installer only once this process has released its files.
          app.relaunch({ execPath: file, args: automatic ? ['/S', '/QUOTAWINGUPDATE'] : [] });
        } else {
          await openPathOrThrow(file, 'package installer');
        }
        markUpdateInstallQuitIntent();
        app.quit();
      }, options),
    options,
  );
}

function beginInstall(automatic: boolean) {
  if (!(view.state === 'ready' || view.state === 'busy') || !offer || !downloaded) return;
  const { version } = offer;
  view = { state: 'installing', version };
  void install(offer, downloaded, automatic).catch((error: unknown) => {
    if (
      error instanceof Error &&
      [CODEX_SWITCH_LOCK_TIMEOUT, CODEX_AUTH_OPERATION_LOCK_TIMEOUT].includes(error.message)
    ) {
      view = { state: 'busy', version };
    } else {
      view = { state: 'failed' };
    }
  });
}

// The renderer can only select an action. URLs, paths and package identities stay in main.
export function controlUpdate(command: UpdateCommand): UpdateView {
  if (command === 'cancel') transfer?.abort();
  const failed = () => {
    view = { state: 'failed' };
  };
  if (command === 'check' && ['idle', 'current', 'failed', 'available'].includes(view.state)) {
    view = { state: 'checking' };
    void check().catch(failed);
  } else if (command === 'download' && view.state === 'available' && offer) {
    view = { state: 'downloading', version: offer.version, percent: 0 };
    transfer = new AbortController();
    void download(offer, transfer).catch(failed);
  } else if (command === 'install') {
    beginInstall(false);
  }
  return view;
}
