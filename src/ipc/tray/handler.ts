import type { NotificationCounts } from '../../codex/accountNotifications';
import { app, type BrowserWindow, Menu, nativeImage, Tray, Notification } from 'electron';
import path from 'path';
import { MANAGER_PRODUCT_NAME } from '../../config/managerBrand';
import { QUICK_SHORTCUT, type DesktopSnapshot } from '../../codex/desktopSwitch';
import { logger } from '../../utils/logger';
import { sendOpenCodexLoginRequest } from '../codex/codexLoginWindowRequest';
import { fillWing, trayQuota } from './quotaIcon';
import { getTrayTexts } from './i18n';

type TrayState = {
  snapshot: DesktopSnapshot | null;
  shortcut: boolean;
  working: boolean;
  refreshFailed: boolean;
  privateMode?: boolean;
};
type Actions = { pick: (id?: string) => void; accounts: () => void; refresh: () => void };
let tray: Tray | null = null;
let rebuild: (() => void) | undefined;
let pendingUpdate: ReturnType<typeof setTimeout> | undefined;
let lastLanguage = 'en';

function clean(label: string) {
  return label.replace(/[\r\n\t]/g, ' ').replaceAll('&', '&&');
}

export function trayItems(
  { snapshot: s, shortcut, working, refreshFailed }: TrayState,
  actions: Actions,
  language: string,
): Electron.MenuItemConstructorOptions[] {
  const t = getTrayTexts(language);
  if (!s) return [{ label: t.loading, enabled: false }];
  const active = s.active;
  const enabled = !working && s.state === 'ready';
  const recommended = s.rows.find((row) => row.id === s.recommended);
  const items: Electron.MenuItemConstructorOptions[] = [
    {
      label: active ? clean([s.live ? t.current : t.last, active.name].join(' · ')) : t.no_session,
      enabled: false,
    },
    ...(active?.quota ?? []).map((q) => ({
      label: clean([q.summary, q.reset].filter(Boolean).join(' · ')),
      enabled: false,
    })),
    ...s.details.map((label) => ({ label: clean(label), enabled: false })),
    { type: 'separator' },
  ];
  if (active && active.health !== 'ready')
    items.push({
      label: [s.live ? t.current : t.last, t[active.health]].join(' · '),
      click: actions.accounts,
    });
  for (const health of ['login', 'exhausted', 'limited'] as const) {
    const count = s.rows.filter((row) => row.health === health).length;
    if (count) items.push({ label: t[health] + ' (' + count + ')', click: actions.accounts });
  }
  if (s.state !== 'ready') items.push({ id: 'state', label: t[s.state], click: actions.accounts });
  if (recommended)
    items.push({
      id: 'recommended',
      label: clean(
        [t.recommended, recommended.name, s.recommendationReason].filter(Boolean).join(' · '),
      ),
      enabled,
      click: () => actions.pick(recommended.id),
    });
  items.push({
    id: 'quick',
    label: t.quick + '   ·   ' + (shortcut ? QUICK_SHORTCUT : t.unavailable),
    click: () => actions.pick(),
  });
  if (s.rows.length)
    items.push({
      label: t.select,
      submenu: s.rows.map((row) => ({
        label: clean(
          [
            row.name,
            row.health === 'ready' ? row.quota.map((q) => q.summary).join('   ') : t[row.health],
          ]
            .filter(Boolean)
            .join('   ·   '),
        ),
        enabled: enabled && row.health === 'ready',
        click: () => actions.pick(row.id),
      })),
    });
  if (refreshFailed) items.push({ label: t.refreshFailed, click: actions.accounts });
  items.push({
    id: 'refresh',
    label: s.hasAccounts ? t.refreshAll : t.refresh_status,
    enabled: s.refreshAllowed && !working,
    click: actions.refresh,
  });
  return items;
}

export function initTray(
  owner: BrowserWindow,
  read: () => TrayState,
  actions: Actions,
  onMenu?: (menu: Menu) => void,
) {
  destroyTray();
  const iconPath =
    process.env.NODE_ENV === 'development'
      ? path.join(process.cwd(), 'src/assets/tray.png')
      : path.join(process.resourcesPath, 'assets', 'tray.png');
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    logger.error('Tray icon not found');
    return;
  }
  const current = new Tray(icon);
  tray = current;
  current.setToolTip(MANAGER_PRODUCT_NAME);
  const show = () => {
    owner.show();
    owner.focus();
  };
  current.on('double-click', () => (owner.isVisible() ? owner.hide() : show()));
  const size = icon.getSize();
  const mask = icon.toBitmap();
  let lastFill = 0;
  let lastTooltip: string = MANAGER_PRODUCT_NAME;
  let lastMenu: string | undefined;
  rebuild = () => {
    const t = getTrayTexts(lastLanguage);
    const state = read();
    const reading = trayQuota(state.snapshot);
    const fill = reading?.remaining ?? 0;
    if (fill !== lastFill) {
      const image =
        fill === 0 ? icon : nativeImage.createFromBitmap(fillWing(mask, size.width, fill), size);
      current.setImage(image);
      lastFill = fill;
    }
    const tooltip = [
      MANAGER_PRODUCT_NAME,
      reading?.summary ?? (state.snapshot?.active ? t.unknown : ''),
    ]
      .filter(Boolean)
      .join(' · ');
    if (tooltip !== lastTooltip) {
      current.setToolTip(tooltip);
      lastTooltip = tooltip;
    }
    const template: Electron.MenuItemConstructorOptions[] = [
      ...trayItems(state, actions, lastLanguage),
      { type: 'separator' },
      {
        label: t.open_login,
        enabled: !state.privateMode && !state.working && state.snapshot?.state === 'ready',
        click: () => {
          const latest = read();
          if (!latest.privateMode && !latest.working && latest.snapshot?.state === 'ready')
            sendOpenCodexLoginRequest(owner);
        },
      },
      { label: t.show_window, click: show },
      { type: 'separator' },
      { label: t.quit, click: () => app.quit() },
    ];
    // The labels alone cannot distinguish accounts with identical display names.
    const key = JSON.stringify([
      template,
      state.snapshot?.recommended,
      state.snapshot?.rows.map((row) => row.id),
    ]);
    if (key === lastMenu) return;
    const menu = Menu.buildFromTemplate(template);
    current.setContextMenu(menu);
    lastMenu = key;
    onMenu?.(menu);
  };
  publishTrayMenu();
}

export function updateTrayMenu(language?: string) {
  if (language) lastLanguage = language;
  if (!rebuild || pendingUpdate) return;
  // Linux exports the entire menu over D-Bus. Publish only the latest snapshot in a burst.
  if (process.platform === 'linux') pendingUpdate = setTimeout(publishTrayMenu, 200);
  else publishTrayMenu();
}

export function flushTrayMenu() {
  clearTimeout(pendingUpdate);
  publishTrayMenu();
}
function publishTrayMenu() {
  pendingUpdate = undefined;
  try {
    rebuild?.();
  } catch (error) {
    logger.error('Failed to display tray status', error);
  }
}
export const setTrayLanguage = updateTrayMenu;
let activeNotification: Notification | undefined;
export function showAccountNotification(
  counts: NotificationCounts,
  language: string,
  open: () => void,
  capture?: (body: string) => void,
) {
  const t = getTrayTexts(language);
  const body = (['login', 'low', 'renewed'] as const)
    .filter((kind) => counts[kind] > 0)
    .map((kind) => t.notices[kind] + ' (' + counts[kind] + ')')
    .join(' · ');
  if (!body) return;
  if (capture) {
    capture(body);
    return;
  }
  showDesktopNotification(body, open);
}

export function showDesktopNotification(body: string, open: () => void) {
  try {
    const title = MANAGER_PRODUCT_NAME;
    if (process.platform === 'win32' && tray) {
      tray.removeAllListeners('balloon-click');
      tray.once('balloon-click', open);
      tray.displayBalloon({ title, content: body, iconType: 'info' });
      return;
    }
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body });
    notification.once('click', open);
    notification.once('failed', () => logger.warn('Desktop notification failed'));
    notification.once('close', () => {
      if (activeNotification === notification) activeNotification = undefined;
    });
    activeNotification = notification;
    notification.show();
  } catch {
    logger.warn('Desktop notifications unavailable');
  }
}
export function destroyTray() {
  activeNotification?.close();
  activeNotification = undefined;
  clearTimeout(pendingUpdate);
  pendingUpdate = undefined;
  rebuild = undefined;
  tray?.destroy();
  tray = null;
}
export function isTrayInitialized() {
  return tray !== null && !tray.isDestroyed();
}
