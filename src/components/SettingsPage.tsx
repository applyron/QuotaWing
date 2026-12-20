import { UpdateSettings } from './settings/UpdateSettings';
import { DataSettings } from './settings/DataSettings';
import { TelegramSettings } from './settings/TelegramSettings';
import { DesktopLink } from './settings/DesktopLink';
import { QUICK_SHORTCUT } from '@/codex/desktopSwitch';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  Database,
  SlidersHorizontal,
  Trash2,
  Activity,
  Check,
  CloudCog,
  Loader2,
  Monitor,
  Moon,
  Save,
  Sun,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAppVersion, getPlatform } from '@/actions/app';
import { setAppLanguage } from '@/actions/language';
import { useAccountPreferences } from '@/hooks/useAccountPreferences';
import { Input } from '@/components/ui/input';
import { OperationsSettingsTab } from '@/components/settings/OperationsSettingsTab';
import { RemovalSettingsTab } from '@/components/settings/RemovalSettingsTab';
import { useTheme } from '@/components/theme-provider';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getPlatformDisplayName } from '@/config/appMetadata';
import { useAppConfig } from '@/hooks/useAppConfig';
import { automationOff, type AppConfig } from '@/types/config';
import type { ThemeMode } from '@/types/theme-mode';
import { APP_SHORTCUT_DEFINITIONS, getAppShortcutLabel } from '@/utils/appShortcuts';

type SettingField = keyof AppConfig | 'theme';

export function SettingsPage() {
  const shortcutStatus = useQuery({
    queryKey: ['app', 'quick-shortcut'],
    queryFn: () => window.electron.quickShortcutAvailable(),
    staleTime: Infinity,
  });
  const { theme, setTheme } = useTheme();
  const { t, i18n } = useTranslation();
  const { config, isLoading, saveConfig, saveState, saveError } = useAppConfig();
  const [activeField, setActiveField] = useState<SettingField | null>(null);
  const { data: appVersion } = useQuery({
    queryKey: ['app', 'version'],
    queryFn: getAppVersion,
    staleTime: Infinity,
  });
  const { data: platform } = useQuery({
    queryKey: ['app', 'platform'],
    queryFn: getPlatform,
    staleTime: Infinity,
  });

  if (isLoading || !config) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-5 p-6">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }

  const persist = async (field: SettingField, next: AppConfig, onError?: () => void) => {
    setActiveField(field);
    try {
      await saveConfig(next);
    } catch {
      onError?.();
    }
  };

  const changeTheme = (nextTheme: ThemeMode) => {
    const previous = theme;
    setTheme(nextTheme);
    void persist('theme', { ...config, theme: nextTheme }, () => setTheme(previous));
  };

  const changeLanguage = (language: string) => {
    const previous = i18n.language;
    setAppLanguage(language, i18n);
    void persist('language', { ...config, language }, () => setAppLanguage(previous, i18n));
  };

  return (
    <div className="page-shell space-y-4" data-testid="settings-page">
      <Tabs
        defaultValue="general"
        orientation="vertical"
        className="preferences"
        onValueChange={() => document.querySelector('main')?.scrollTo(0, 0)}
      >
        <div className="preferences-index">
          <h1>{t('settings.title')}</h1>
          <TabsList aria-label={t('settings.title')}>
            <TabsTrigger value="general">
              <SlidersHorizontal />
              {t('settings.general')}
            </TabsTrigger>
            <TabsTrigger value="alerts">
              <Bell />
              {t('settings.alerts.tab')}
            </TabsTrigger>
            <TabsTrigger value="data">
              <Database />
              {t('settings.data.tab')}
            </TabsTrigger>
            <TabsTrigger value="operations">
              <Activity />
              {t('settings.operations.tab')}
            </TabsTrigger>
            <TabsTrigger value="removal">
              <Trash2 />
              {t('settings.removal.tab')}
            </TabsTrigger>
          </TabsList>
          <div className="text-muted-foreground mt-5 border-t px-3 pt-4 text-xs">
            QuotaWing · {appVersion ?? '—'}
            <div className="mt-1">{t('settings.publisher')}</div>
          </div>
        </div>
        <TabsContent value="general" className="mt-4 space-y-4">
          <SettingsGroup title={t('settings.appearance.title')}>
            <SettingRow
              label={t('settings.theme.title')}
              description={t('settings.theme.description')}
              status={
                <SaveStatus visible={activeField === 'theme'} state={saveState} error={saveError} />
              }
            >
              <div className="theme-grid" role="radiogroup" aria-label={t('settings.theme.title')}>
                {(
                  [
                    ['system', Monitor],
                    ['light', Sun],
                    ['dark', Moon],
                  ] as const
                ).map(([value, Icon]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={config.theme === value}
                    data-preview={value}
                    onClick={() => changeTheme(value)}
                  >
                    <span aria-hidden className="theme-preview">
                      <i />
                    </span>
                    <Icon size={14} />
                    <span>{t(`settings.theme.${value}`)}</span>
                  </button>
                ))}
              </div>
            </SettingRow>
            <SettingRow
              label={t('settings.language.title')}
              description={t('settings.language.description')}
              status={
                <SaveStatus
                  visible={activeField === 'language'}
                  state={saveState}
                  error={saveError}
                />
              }
            >
              <Select value={config.language} onValueChange={changeLanguage}>
                <SelectTrigger className="w-[170px]" aria-label={t('settings.language.title')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="tr">{t('settings.language.turkish')}</SelectItem>
                  <SelectItem value="en">{t('settings.language.english')}</SelectItem>
                </SelectContent>
              </Select>
            </SettingRow>
          </SettingsGroup>

          <SettingsGroup
            title={t('settings.automation.title')}
            description={t('settings.automation.description')}
          >
            <SettingRow
              label={t('settings.startup.auto_startup')}
              description={t('settings.startup.auto_startup_desc')}
              status={
                <SaveStatus
                  visible={activeField === 'auto_startup'}
                  state={saveState}
                  error={saveError}
                />
              }
            >
              <Switch
                id="auto-startup"
                aria-label={t('settings.startup.auto_startup')}
                checked={config.auto_startup}
                onCheckedChange={(auto_startup) =>
                  void persist('auto_startup', { ...config, auto_startup })
                }
              />
            </SettingRow>
            {(platform === 'linux' || platform === 'win32') && (
              <>
                <DesktopLink
                  enabled={!!config.shared_desktop}
                  options={config.shared_desktop ? config.automation : automationOff}
                  configure={(automation) =>
                    void persist('automation', { ...config, shared_desktop: true, automation })
                  }
                  saving={saveState === 'saving'}
                  onChange={(shared_desktop) =>
                    void persist('shared_desktop', {
                      ...config,
                      shared_desktop,
                      automation: automationOff,
                    })
                  }
                />
                <SaveStatus
                  visible={activeField === 'automation' || activeField === 'shared_desktop'}
                  state={saveState}
                  error={saveError}
                />
              </>
            )}
          </SettingsGroup>

          <SettingsGroup
            title={t('settings.shortcuts.title')}
            description={t('settings.shortcuts.description')}
          >
            <div className="grid gap-x-6 sm:grid-cols-2">
              {APP_SHORTCUT_DEFINITIONS.map((shortcut) => (
                <div
                  key={shortcut.id}
                  className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--hud-border-soft)] py-2 text-sm last:border-0"
                >
                  <span>{t(shortcut.translationKey)}</span>
                  <kbd className="text-muted-foreground rounded-md border border-[var(--hud-border-soft)] bg-[var(--hud-panel-alt)] px-2 py-1 text-xs">
                    {getAppShortcutLabel(shortcut.id)}
                  </kbd>
                </div>
              ))}
              <div className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm">
                <span>
                  {t('settings.shortcuts.quickSwitch')}
                  {(shortcutStatus.data === false || shortcutStatus.isError) && (
                    <small className="text-muted-foreground block">
                      {t('settings.shortcuts.unavailable')}
                    </small>
                  )}
                </span>
                <kbd className="text-muted-foreground rounded-md border border-[var(--hud-border-soft)] bg-[var(--hud-panel-alt)] px-2 py-1 text-xs">
                  {QUICK_SHORTCUT}
                </kbd>
              </div>
            </div>
          </SettingsGroup>
        </TabsContent>
        <TabsContent value="alerts" className="mt-4 space-y-4">
          <SettingsGroup title="Telegram" description={t('settings.telegram.description')}>
            <TelegramSettings />
          </SettingsGroup>
          <NotificationSettings />
        </TabsContent>
        <TabsContent value="data" className="mt-4">
          <DataSettings />
        </TabsContent>
        <TabsContent value="operations" className="mt-4 space-y-4">
          <SettingsGroup
            title={t('settings.about.title')}
            description={t('settings.about.description')}
          >
            <div className="grid gap-3 py-4 text-sm sm:grid-cols-2">
              <InfoItem
                label={t('settings.version')}
                value={<Badge variant="secondary">{appVersion ?? '—'}</Badge>}
              />
              <InfoItem
                label={t('settings.platform')}
                value={platform ? getPlatformDisplayName(platform) : '—'}
              />
            </div>
            <SettingRow
              label={t('settings.update.mode')}
              description={t('settings.update.description')}
              status={
                <SaveStatus
                  visible={activeField === 'updates'}
                  state={saveState}
                  error={saveError}
                />
              }
            >
              <Select
                value={config.updates ?? 'notify'}
                onValueChange={(updates) => {
                  if (updates === 'off' || updates === 'notify' || updates === 'auto')
                    void persist('updates', { ...config, updates });
                }}
              >
                <SelectTrigger className="w-[204px]" aria-label={t('settings.update.mode')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['off', 'notify', 'auto'] as const).map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {t(`settings.update.${mode}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
            <UpdateSettings />
          </SettingsGroup>
          <OperationsSettingsTab />
        </TabsContent>
        <TabsContent value="removal" className="mt-4">
          <RemovalSettingsTab />
        </TabsContent>
      </Tabs>
      <p className="text-muted-foreground border-t pt-4 text-xs">{t('settings.description')}</p>
    </div>
  );
}

function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="operational-panel overflow-hidden">
      <div className="border-b border-[var(--hud-border-soft)] px-5 py-4">
        <h2 className="text-base leading-6 font-semibold">{title}</h2>
        {description && <p className="text-muted-foreground mt-0.5 text-xs">{description}</p>}
      </div>
      <div className="divide-y divide-[var(--hud-border-soft)] px-5">{children}</div>
    </section>
  );
}

function SettingRow({
  label,
  description,
  status,
  children,
}: {
  label: string;
  description: string;
  status: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="setting-row grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
      <div>
        <div className="text-sm font-semibold">{label}</div>
        <p className="text-muted-foreground mt-1 max-w-xl text-xs leading-5">{description}</p>
        <div className="mt-1 empty:hidden" aria-live="polite">
          {status}
        </div>
      </div>
      <div className="justify-self-start sm:justify-self-end">{children}</div>
    </div>
  );
}

function SaveStatus({
  visible,
  state,
  error,
}: {
  visible: boolean;
  state: 'idle' | 'saving' | 'saved' | 'error';
  error: string | null;
}) {
  const { t } = useTranslation();
  if (!visible || state === 'idle') return null;
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs ${state === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}
      role={state === 'error' ? 'alert' : 'status'}
    >
      {state === 'saving' ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : state === 'saved' ? (
        <Check className="text-primary h-3.5 w-3.5" />
      ) : state === 'error' ? (
        <CloudCog className="h-3.5 w-3.5" />
      ) : (
        <Save className="h-3.5 w-3.5" />
      )}
      {state === 'saving'
        ? t('settings.saveState.saving')
        : state === 'saved'
          ? t('settings.saveState.saved')
          : error || t('settings.saveState.failed')}
    </span>
  );
}

function InfoItem({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-[var(--hud-panel-alt)] p-3">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="mt-1 font-medium">{value}</div>
    </div>
  );
}

function NotificationSettings() {
  const { t } = useTranslation();
  const { prefs, save, unavailable } = useAccountPreferences();
  const options = prefs.notifications;
  const toggles = [
    ['quiet', t('settings.alerts.quiet'), t('settings.alerts.quietHelp')],
    ['low', t('settings.alerts.low'), t('settings.alerts.lowHelp')],
    ['renewed', t('settings.alerts.renewed'), t('settings.alerts.renewedHelp')],
    ['login', t('settings.alerts.login'), t('settings.alerts.loginHelp')],
  ] as const;
  function update(change: Partial<typeof options>) {
    return save({ ...prefs, notifications: { ...options, ...change } });
  }
  return (
    <SettingsGroup
      title={t('settings.alerts.title')}
      description={t('settings.alerts.description')}
    >
      {unavailable && (
        <p role="alert" className="py-3">
          {t('codex.organize.failed')}
        </p>
      )}
      {toggles.map(([key, label, description]) => (
        <div key={key} className="space-y-3 py-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <label htmlFor={'notify-' + key} className="text-sm font-semibold">
                {label}
              </label>
              <p className="text-muted-foreground mt-1 text-xs leading-5">{description}</p>
            </div>
            <Switch
              id={'notify-' + key}
              checked={options[key]}
              disabled={unavailable}
              onCheckedChange={(value) => update({ [key]: value })}
            />
          </div>
          {key === 'low' && (
            <div className="flex flex-wrap gap-4">
              {(['short', 'weekly'] as const).map((period) => (
                <label className="flex items-center gap-2 text-xs font-medium" key={period}>
                  {period === 'short' ? t('settings.alerts.short') : t('settings.alerts.weekly')}
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    className="w-24 tabular-nums"
                    disabled={!options.low || unavailable}
                    defaultValue={options[period]}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                    }}
                    onBlur={(event) => {
                      const field = event.currentTarget;
                      if (
                        !field.validity.valid ||
                        !Number.isInteger(field.valueAsNumber) ||
                        (field.valueAsNumber !== options[period] &&
                          !update({ [period]: field.valueAsNumber }))
                      )
                        field.value = String(options[period]);
                    }}
                  />
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
    </SettingsGroup>
  );
}
