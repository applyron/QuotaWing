import { useState } from 'react';
import { AlertTriangle, Loader2, ShieldCheck, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useRemovalPreparation } from '@/hooks/useRemovalPreparation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { RemovalMode } from '@/removal/service';

const CONFIRMATION = {
  tr: 'TÜM VERİLERİ SİL',
  en: 'DELETE ALL DATA',
} as const;

export function RemovalSettingsTab() {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<RemovalMode>('preserve');
  const [confirmation, setConfirmation] = useState('');
  const { status, busy, unknown, prepare } = useRemovalPreparation();
  const language = i18n.language.toLowerCase().startsWith('tr') ? 'tr' : 'en';
  const requiredConfirmation = CONFIRMATION[language];
  const isDeleteConfirmed = confirmation.trim() === requiredConfirmation;

  const selectedMode = status?.restartRequired ? (status.mode ?? mode) : mode;
  const choicesDisabled = busy || Boolean(status?.restartRequired);

  return (
    <section className="operational-panel overflow-hidden" data-testid="removal-settings">
      <div className="border-b border-[var(--hud-border-soft)] px-5 py-4">
        <h2 className="text-base leading-6 font-semibold">{t('settings.removal.title')}</h2>
        <p className="text-muted-foreground mt-0.5 max-w-2xl text-xs leading-5">
          {t('settings.removal.description')}
        </p>
      </div>

      <div className="space-y-5 p-5">
        <div
          className="grid gap-3 sm:grid-cols-2"
          role="radiogroup"
          aria-label={t('settings.removal.modeLabel')}
        >
          <RemovalChoice
            checked={selectedMode === 'preserve'}
            disabled={choicesDisabled}
            icon={<ShieldCheck className="h-5 w-5" />}
            title={t('settings.removal.preserve.title')}
            description={t('settings.removal.preserve.description')}
            onSelect={() => {
              setMode('preserve');
            }}
          />
          <RemovalChoice
            checked={selectedMode === 'delete_all'}
            disabled={choicesDisabled}
            danger
            icon={<Trash2 className="h-5 w-5" />}
            title={t('settings.removal.deleteAll.title')}
            description={t('settings.removal.deleteAll.description')}
            onSelect={() => {
              setMode('delete_all');
            }}
          />
        </div>

        {selectedMode === 'delete_all' && (
          <div className="border-destructive/40 bg-destructive/5 rounded-xl border p-4">
            <div className="flex gap-3">
              <AlertTriangle className="text-destructive mt-0.5 h-5 w-5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-3">
                <p className="text-sm font-semibold">{t('settings.removal.confirmation.title')}</p>
                <p className="text-muted-foreground text-xs leading-5">
                  {t('settings.removal.confirmation.description', {
                    confirmation: requiredConfirmation,
                  })}
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="removal-confirmation">
                    {t('settings.removal.confirmation.label')}
                  </Label>
                  <Input
                    id="removal-confirmation"
                    autoComplete="off"
                    spellCheck={false}
                    value={confirmation}
                    disabled={busy}
                    onChange={(event) => setConfirmation(event.target.value)}
                    placeholder={requiredConfirmation}
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {unknown && (
          <p className="text-muted-foreground text-sm" role="status">
            {t('settings.removal.observing')}
          </p>
        )}
        {!unknown && status?.state === 'preparing' && (
          <p className="text-muted-foreground text-sm" role="status">
            {t('settings.removal.preparing')}
          </p>
        )}
        {!unknown && status?.state === 'failed' && (
          <p className="text-destructive text-sm" role="alert">
            {t(`settings.removal.errors.${status.errorCode ?? 'cleanup_failed'}`)}
          </p>
        )}

        <div className="flex justify-end">
          <Button
            variant={selectedMode === 'delete_all' ? 'destructive' : 'default'}
            disabled={busy || (selectedMode === 'delete_all' && !isDeleteConfirmed)}
            onClick={() =>
              void prepare({
                mode: selectedMode,
                ...(selectedMode === 'delete_all' ? { confirmation } : {}),
              })
            }
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('settings.removal.action')}
          </Button>
        </div>
      </div>
    </section>
  );
}

function RemovalChoice({
  checked,
  danger = false,
  icon,
  title,
  description,
  onSelect,
  disabled,
}: {
  checked: boolean;
  danger?: boolean;
  icon: React.ReactNode;
  title: string;
  description: string;
  onSelect(): void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      className={`rounded-xl border p-4 text-left transition-colors ${
        checked
          ? danger
            ? 'border-destructive bg-destructive/5'
            : 'border-primary bg-primary/5'
          : 'border-[var(--hud-border-soft)] hover:bg-[var(--hud-panel-alt)]'
      }`}
      onClick={onSelect}
    >
      <span className="mb-3 block">{icon}</span>
      <span className="block text-sm font-semibold">{title}</span>
      <span className="text-muted-foreground mt-1 block text-xs leading-5">{description}</span>
    </button>
  );
}
