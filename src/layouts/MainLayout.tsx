import { useEffect } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { EyeOff, Search, LayoutDashboard, Settings, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import appIcon from '@/assets/icon.png';
import { CommandPalette } from '@/components/CommandPalette';
import { RouteErrorState } from '@/components/RouteErrorState';
import { StatusBar } from '@/components/StatusBar';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { PRIVACY_SHORTCUT } from '@/codex/desktopSwitch';
import { useConnectivityStatus } from '@/hooks/useConnectivityStatus';

import {
  APP_SHORTCUT_EVENTS,
  dispatchAppShortcutEvent,
  getAppShortcutLabel,
  type AppShortcutId,
} from '@/utils/appShortcuts';

export function MainLayout() {
  const location = useLocation();
  const { t } = useTranslation();
  const { toast } = useToast();
  const connectivityStatus = useConnectivityStatus();

  const appName = t('appName', 'QuotaWing');
  const navItems = [
    { to: '/', icon: LayoutDashboard, label: t('nav.dashboard'), shortcutId: 'dashboard' },
    { to: '/accounts', icon: Users, label: t('nav.accounts'), shortcutId: 'accounts' },
    { to: '/settings', icon: Settings, label: t('nav.settings'), shortcutId: 'settings' },
  ] satisfies Array<{
    to: '/' | '/accounts' | '/settings';
    icon: typeof LayoutDashboard;
    label: string;
    shortcutId: AppShortcutId;
  }>;

  useEffect(() => {
    return window.electron?.onAppAlreadyRunning?.(() => {
      toast({
        title: t('app.alreadyRunning.title', 'QuotaWing is already running'),
        description: t(
          'app.alreadyRunning.description',
          'The existing window was focused instead of starting a second instance.',
        ),
      });
    });
  }, [t, toast]);

  return (
    <div className="bg-background text-foreground flex h-screen flex-col overflow-hidden">
      <header className="bg-card border-b">
        <div className="topbar">
          <div className="wordmark">
            <img src={appIcon} alt="" width={34} height={34} draggable={false} />
            <span>{appName}</span>
          </div>
          <nav className="app-nav" aria-label={t('nav.primary')}>
            {navItems.map((item) => {
              const isActive =
                item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  title={`${item.label} (${getAppShortcutLabel(item.shortcutId)})`}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={item.label}
                >
                  <item.icon className="size-[17px] shrink-0" strokeWidth={isActive ? 2.3 : 1.8} />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </nav>
          <div className="flex items-center gap-1 justify-self-end">
            <StatusBar />
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('settings.data.hide')}
              title={t('settings.data.hide') + ' (' + PRIVACY_SHORTCUT + ')'}
              onClick={() => void window.electron.privacy(true)}
            >
              <EyeOff />
            </Button>
            <Button
              variant="outline"
              className="command-trigger"
              aria-keyshortcuts="Control+K"
              onClick={() => dispatchAppShortcutEvent(APP_SHORTCUT_EVENTS.openCommandPalette)}
              title={t('commandPalette.title') + ' (' + getAppShortcutLabel('commandPalette') + ')'}
            >
              <Search />
              <span className="sr-only">{t('commandPalette.shortLabel')}</span>
              <kbd className="text-xs">{getAppShortcutLabel('commandPalette')}</kbd>
            </Button>
          </div>
        </div>
      </header>
      <main key={location.pathname} className="bg-background relative min-w-0 flex-1 overflow-auto">
        <ErrorBoundary
          resetKeys={[location.pathname]}
          fallbackRender={({ error, resetErrorBoundary }) => (
            <RouteErrorState
              error={error}
              onRetry={resetErrorBoundary}
              testId="layout-error-state"
            />
          )}
        >
          {connectivityStatus === 'network_hint_unavailable' ? (
            <div
              className="sticky top-0 z-20 border-b border-[var(--hud-warning-soft-border)] bg-[var(--hud-warning-soft-bg)] px-5 py-3"
              data-testid="network-hint-banner"
              role="status"
              aria-live="polite"
            >
              <div className="text-sm font-semibold">{t('app.networkHint.title')}</div>
              <div className="text-muted-foreground mt-0.5 text-xs">
                {t('app.networkHint.description')}
              </div>
            </div>
          ) : null}
          <div className="min-h-full">
            <Outlet />
          </div>
        </ErrorBoundary>
      </main>
      <CommandPalette />
    </div>
  );
}
