import { PrivatePanel } from './components/PrivatePanel';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { syncWithLocalTheme } from './actions/theme';
import { setAppLanguage, updateAppLanguage } from './actions/language';
import { ThemeProvider, useTheme } from '@/components/theme-provider';
import { Skeleton } from '@/components/ui/skeleton';
import { Toaster } from '@/components/ui/toaster';
import { LOCAL_STORAGE_KEYS } from '@/constants';
import { useAppConfig } from '@/hooks/useAppConfig';
import { useDesktopSwitch } from '@/hooks/useDesktopSwitch';
import { useCodexMonitorUpdates } from '@/hooks/useCodexMonitorUpdates';
import {
  bindAppShortcuts,
  dispatchAppShortcutEvent,
  APP_SHORTCUT_EVENTS,
} from '@/utils/appShortcuts';
import './localization/i18n';
import { router } from './utils/routes';

const isDashboard = () => router.state.location.pathname === '/';
export function App() {
  const { i18n } = useTranslation();
  const { config, isLoading } = useAppConfig();
  useCodexMonitorUpdates();
  const [privacy, setPrivacy] = useState<boolean>();
  useEffect(() => {
    let changed = false;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === 'F9' &&
        event.ctrlKey &&
        event.shiftKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        if (!event.repeat) void window.electron.privacy('key');
      }
    };
    window.addEventListener('keydown', onKey, true);
    const off = window.electron.onPrivacy((value) => {
      changed = true;
      setPrivacy(value);
    });
    void window.electron
      .privacy()
      .then((value) => {
        if (!changed) setPrivacy(value);
      })
      .catch(() => setPrivacy(true));
    return () => {
      changed = true;
      window.removeEventListener('keydown', onKey, true);
      off();
    };
  }, []);
  const snapshot = useDesktopSwitch(
    () => void router.navigate({ to: '/accounts' }),
    () => !privacy && isDashboard(),
  );

  const { setTheme } = useTheme();
  useEffect(() => {
    if (!config) return;
    // An imported profile has settings before it has renderer storage.
    if (localStorage.getItem(LOCAL_STORAGE_KEYS.THEME) === null) {
      setTheme(config.theme);
    }
  }, [config, setTheme]);

  useEffect(() => {
    if (localStorage.getItem(LOCAL_STORAGE_KEYS.THEME) !== null) void syncWithLocalTheme();
  }, []);

  useEffect(() => {
    if (!window.electron?.onOpenCodexLogin) {
      return undefined;
    }

    return window.electron.onOpenCodexLogin(() => {
      void router.navigate({ to: '/accounts' }).finally(() => {
        window.setTimeout(() => {
          dispatchAppShortcutEvent(APP_SHORTCUT_EVENTS.openCodexLogin);
        }, 0);
      });
    });
  }, []);

  useEffect(() => {
    let active = true;

    const storedLanguage = localStorage.getItem(LOCAL_STORAGE_KEYS.LANGUAGE);
    if (!storedLanguage) {
      if (!config) {
        return () => {
          active = false;
        };
      }

      if (active) {
        setAppLanguage(config.language || 'tr', i18n);
      }
    } else {
      updateAppLanguage(i18n);
      if (window.electron?.changeLanguage) {
        window.electron.changeLanguage(i18n.language);
      }
    }

    return () => {
      active = false;
    };
  }, [config, i18n]);

  useEffect(() => {
    if (!config) {
      return;
    }

    const cleanup = bindAppShortcuts(window, {
      getPathname: () => router.state.location.pathname,
      navigate: (to) => {
        void router.navigate({ to });
      },
      reload: () => {
        window.location.reload();
      },
      refreshCodexAccounts: () => {
        dispatchAppShortcutEvent(APP_SHORTCUT_EVENTS.refreshCodexAccounts);
      },
      openCommandPalette: () => {
        dispatchAppShortcutEvent(APP_SHORTCUT_EVENTS.openCommandPalette);
      },
      hasOpenProductDialog: () =>
        Boolean(document.querySelector('[role="dialog"][data-state="open"]')),
    });

    return cleanup;
  }, [config]);

  if (isLoading || !config || privacy === undefined) {
    return (
      <div
        className="bg-background flex h-screen overflow-hidden p-4"
        aria-label={i18n.t('app.loading')}
      >
        <Skeleton className="h-full w-16 shrink-0 rounded-2xl" />
        <div className="flex-1 space-y-4 p-6">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-52 w-full rounded-2xl" />
          <Skeleton className="h-28 w-full rounded-2xl" />
        </div>
      </div>
    );
  }

  if (privacy) return <PrivatePanel data={snapshot} />;
  return (
    <>
      <RouterProvider router={router} />
      <Toaster />
    </>
  );
}

const queryClient = new QueryClient();

const rootElement = document.getElementById('app');

if (rootElement) {
  const root = createRoot(rootElement);
  root.render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider storageKey={LOCAL_STORAGE_KEYS.THEME} defaultTheme="system">
          <App />
        </ThemeProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
