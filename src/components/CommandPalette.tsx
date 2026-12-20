import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAccountPreferences } from '@/hooks/useAccountPreferences';
import { preferenceFor } from '@/codex/accountPreferences';
import { useTranslation } from 'react-i18next';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowRight,
  Command,
  LayoutDashboard,
  Plus,
  RefreshCcw,
  Search,
  Settings,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/use-toast';
import {
  useActivateCodexAccount,
  useCodexAccounts,
  useRefreshAllCodexAccounts,
} from '@/hooks/useCodex';
import { useQuotaClock } from '@/hooks/useQuotaClock';
import { getCodexHealthState } from '@/codex/codexHealth';
import { getCodexAccountDisplayIdentity } from '@/codex/codexIdentity';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';
import { APP_SHORTCUT_EVENTS, dispatchAppShortcutEvent } from '@/utils/appShortcuts';
import { cn } from '@/lib/utils';
import { isCredentialStorageReady, useServiceHealth } from '@/hooks/useServiceHealth';

type PaletteCommand = {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  keywords: string;
  disabled?: boolean;
  run: () => void;
};

export function CommandPalette() {
  const { prefs } = useAccountPreferences();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const accountsQuery = useCodexAccounts();
  const now = useQuotaClock((accountsQuery.data ?? []).map((account) => account.snapshot));
  const serviceHealthQuery = useServiceHealth();
  const credentialStorageReady = isCredentialStorageReady(serviceHealthQuery.data);
  const refreshAll = useRefreshAllCodexAccounts();
  const activate = useActivateCodexAccount();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const activeIndexRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectIndex = useCallback((index: number) => {
    activeIndexRef.current = index;
    setActiveIndex(index);
  }, []);

  useEffect(() => {
    const handleOpen = () => {
      setQuery('');
      selectIndex(0);
      setOpen(true);
    };
    window.addEventListener(APP_SHORTCUT_EVENTS.openCommandPalette, handleOpen);
    return () => window.removeEventListener(APP_SHORTCUT_EVENTS.openCommandPalette, handleOpen);
  }, [selectIndex]);

  const runSafely = useCallback(
    (action: () => Promise<unknown>, title: string) => {
      setOpen(false);
      void action().catch((error) => {
        toast({
          title,
          description: getLocalizedErrorMessage(error, t),
          variant: 'destructive',
        });
      });
    },
    [t, toast],
  );

  const commands = useMemo<PaletteCommand[]>(() => {
    const routeCommands: PaletteCommand[] = [
      {
        id: 'route-dashboard',
        label: t('commandPalette.commands.dashboard'),
        description: t('commandPalette.groups.navigation'),
        icon: LayoutDashboard,
        keywords: 'dashboard control panel',
        run: () => {
          setOpen(false);
          void navigate({ to: '/' });
        },
      },
      {
        id: 'route-accounts',
        label: t('commandPalette.commands.accounts'),
        description: t('commandPalette.groups.navigation'),
        icon: Users,
        keywords: 'accounts codex hesaplar',
        run: () => {
          setOpen(false);
          void navigate({ to: '/accounts' });
        },
      },
      {
        id: 'route-settings',
        label: t('commandPalette.commands.settings'),
        description: t('commandPalette.groups.navigation'),
        icon: Settings,
        keywords: 'settings ayarlar',
        run: () => {
          setOpen(false);
          void navigate({ to: '/settings' });
        },
      },
      {
        id: 'refresh-accounts',
        label: t('commandPalette.commands.refreshAll'),
        description: t('commandPalette.groups.actions'),
        icon: RefreshCcw,
        keywords: 'refresh all accounts yenile',
        disabled: !credentialStorageReady,
        run: () => runSafely(() => refreshAll.mutateAsync(), t('codex.toast.refreshFailedTitle')),
      },
      {
        id: 'add-account',
        label: t('commandPalette.commands.addAccount'),
        description: t('commandPalette.groups.actions'),
        icon: Plus,
        keywords: 'add login account hesap ekle',
        disabled: !credentialStorageReady,
        run: () => {
          setOpen(false);
          void navigate({ to: '/accounts' }).then(() =>
            dispatchAppShortcutEvent(APP_SHORTCUT_EVENTS.openCodexLogin),
          );
        },
      },
    ];

    const accountCommands = (accountsQuery.data ?? [])
      .filter(
        (account) =>
          !account.isActive &&
          !preferenceFor(prefs, account).archived &&
          getCodexHealthState(account, now) === 'ready',
      )
      .map<PaletteCommand>((account) => {
        const identity = getCodexAccountDisplayIdentity({
          ...account,
          planType: account.snapshot?.session.planType,
        });
        return {
          id: `activate-${account.id}`,
          label: t('commandPalette.commands.activateAccount', { identity }),
          description: t('commandPalette.groups.accounts'),
          icon: Zap,
          keywords: `${identity} ${account.email ?? ''} ${account.accountId}`,
          disabled:
            !credentialStorageReady ||
            activate.isPending ||
            activate.activation.trackingUnavailable,
          run: () =>
            runSafely(() => activate.mutateAsync(account.id), t('codex.toast.activateFailedTitle')),
        };
      });

    return [...routeCommands, ...accountCommands];
  }, [
    now,
    prefs,
    accountsQuery.data,
    activate,
    credentialStorageReady,
    navigate,
    refreshAll,
    runSafely,
    t,
  ]);

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredCommands = commands.filter((command) =>
    `${command.label} ${command.description} ${command.keywords}`
      .toLocaleLowerCase()
      .includes(normalizedQuery),
  );

  useEffect(() => selectIndex(0), [query, selectIndex]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selectIndex(Math.min(activeIndexRef.current + 1, filteredCommands.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selectIndex(Math.max(activeIndexRef.current - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const command = filteredCommands[activeIndexRef.current];
      if (command && !command.disabled) command.run();
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        data-command-palette
        className="top-[18%] max-h-[68vh] max-w-xl translate-y-0 gap-0 overflow-hidden rounded-2xl border-[var(--hud-border-strong)] bg-[var(--hud-panel-floating)] p-0 shadow-[var(--hud-shadow-high)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <DialogTitle className="sr-only">{t('commandPalette.title')}</DialogTitle>
        <DialogDescription className="sr-only">{t('commandPalette.description')}</DialogDescription>
        <div className="flex items-center gap-3 border-b bg-[var(--hud-panel-alt)] pr-12 pl-5">
          <Search className="h-5 w-5 text-[var(--hud-text-subtle)]" />
          <Input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('commandPalette.placeholder')}
            aria-label={t('commandPalette.searchLabel')}
            className="h-14 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
          />
          <kbd className="rounded-md border border-[var(--hud-border-soft)] px-2 py-1 text-xs text-[var(--hud-text-subtle)]">
            Esc
          </kbd>
        </div>
        <div className="max-h-[420px] overflow-y-auto p-2" role="listbox">
          {filteredCommands.length === 0 ? (
            <div className="text-muted-foreground px-4 py-10 text-center text-sm" role="status">
              {t('commandPalette.empty')}
            </div>
          ) : (
            filteredCommands.map((command, index) => {
              const Icon = command.icon;
              return (
                <button
                  key={command.id}
                  type="button"
                  role="option"
                  aria-selected={index === activeIndex}
                  aria-disabled={command.disabled || undefined}
                  disabled={command.disabled}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50',
                    index === activeIndex
                      ? 'text-foreground bg-accent'
                      : 'text-muted-foreground hover:bg-[var(--hud-surface-hover)]',
                  )}
                  onPointerMove={(event) => {
                    if (event.movementX !== 0 || event.movementY !== 0) selectIndex(index);
                  }}
                  onClick={command.run}
                >
                  <span className="text-primary flex size-6 shrink-0 items-center justify-center">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="text-foreground block truncate text-sm font-semibold">
                      {command.label}
                    </span>
                    <span className="mt-0.5 block text-xs">{command.description}</span>
                  </span>
                  {index === activeIndex ? <ArrowRight className="text-primary h-4 w-4" /> : null}
                </button>
              );
            })
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-[var(--hud-border-soft)] px-5 py-3 text-xs text-[var(--hud-text-subtle)]">
          <Command className="h-3.5 w-3.5" />
          {t('commandPalette.hint')}
        </div>
      </DialogContent>
    </Dialog>
  );
}
