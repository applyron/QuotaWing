export const APP_SHORTCUT_EVENTS = {
  refreshCodexAccounts: 'quotawing:shortcut:refresh-codex-accounts',
  openCodexLogin: 'quotawing:codex:open-login',
  openCommandPalette: 'quotawing:shortcut:open-command-palette',
} as const;

export type AppShortcutId =
  'dashboard' | 'accounts' | 'settings' | 'commandPalette' | 'refreshAccounts' | 'reloadWindow';

export const APP_SHORTCUT_DEFINITIONS: Array<{
  id: AppShortcutId;
  translationKey: string;
  label: string;
}> = [
  {
    id: 'dashboard',
    translationKey: 'settings.shortcuts.items.dashboard',
    label: 'Ctrl+1',
  },
  {
    id: 'accounts',
    translationKey: 'settings.shortcuts.items.accounts',
    label: 'Ctrl+2',
  },
  {
    id: 'settings',
    translationKey: 'settings.shortcuts.items.settings',
    label: 'Ctrl+3',
  },
  {
    id: 'commandPalette',
    translationKey: 'settings.shortcuts.items.commandPalette',
    label: 'Ctrl+K',
  },
  {
    id: 'refreshAccounts',
    translationKey: 'settings.shortcuts.items.refreshAccounts',
    label: 'Ctrl+R',
  },
  {
    id: 'reloadWindow',
    translationKey: 'settings.shortcuts.items.reloadWindow',
    label: 'F5',
  },
];

export function getAppShortcutLabel(id: AppShortcutId): string {
  const shortcut = APP_SHORTCUT_DEFINITIONS.find((item) => item.id === id);
  return shortcut ? shortcut.label : '';
}

export function dispatchAppShortcutEvent(
  eventName: (typeof APP_SHORTCUT_EVENTS)[keyof typeof APP_SHORTCUT_EVENTS],
  detail?: unknown,
): void {
  window.dispatchEvent(new CustomEvent(eventName, { detail }));
}

function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const tagName = target.tagName.toLowerCase();
  return (
    target.isContentEditable ||
    tagName === 'input' ||
    tagName === 'textarea' ||
    tagName === 'select' ||
    Boolean(target.closest('[contenteditable="true"]'))
  );
}

type ShortcutBindingOptions = {
  getPathname: () => string;
  navigate: (to: string) => void;
  reload: () => void;
  refreshCodexAccounts: () => void;
  openCommandPalette: () => void;
  hasOpenProductDialog?: () => boolean;
};

export function bindAppShortcuts(
  windowObject: Window,
  options: ShortcutBindingOptions,
): () => void {
  const handler = (event: KeyboardEvent) => {
    const hasPrimaryModifier = event.ctrlKey && !event.metaKey;
    const normalizedKey = event.key.toLowerCase();

    if (
      normalizedKey === 'k' &&
      hasPrimaryModifier &&
      !event.altKey &&
      !event.shiftKey &&
      !options.hasOpenProductDialog?.()
    ) {
      event.preventDefault();
      options.openCommandPalette();
      return;
    }

    if (isEditableShortcutTarget(event.target)) {
      return;
    }

    if (event.key === 'F5') {
      event.preventDefault();
      options.reload();
      return;
    }

    if (!hasPrimaryModifier || event.altKey || event.shiftKey) {
      return;
    }

    const routeByKey: Record<string, string> = {
      '1': '/',
      '2': '/accounts',
      '3': '/settings',
    };
    if (routeByKey[normalizedKey]) {
      event.preventDefault();
      options.navigate(routeByKey[normalizedKey]);
      return;
    }

    if (normalizedKey === 'r' && options.getPathname() === '/accounts') {
      event.preventDefault();
      options.refreshCodexAccounts();
    }
  };

  windowObject.addEventListener('keydown', handler);
  return () => windowObject.removeEventListener('keydown', handler);
}
