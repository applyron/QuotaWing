import { useTranslation } from 'react-i18next';
import { useCodexAccounts } from '@/hooks/useCodex';
import { accountIdentity } from '@/hooks/useCodexAccountOverview';
import type { Automation } from '@/types/config';
import type { AutomationStatus } from '@/types/desktop';
import { ipc } from '@/ipc/manager';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';

export function RecoverySettings({
  options,
  configure,
  saving,
  status,
}: {
  options: Automation;
  configure: (o: Automation) => void;
  saving: boolean;
  status?: AutomationStatus;
}) {
  const { t } = useTranslation();
  const query = useCodexAccounts();
  const target = query.data?.find((a) => a.id === status?.target);
  const locked = saving || status?.state === 'switching' || status?.state === 'recovering';
  const controls = [
    ['autoSwitch', t('settings.recovery.autoSwitch'), t('settings.recovery.switchHelp')],
    [
      'recoverOnRestart',
      t('settings.recovery.recoverOnRestart'),
      t('settings.recovery.restartHelp'),
    ],
  ] as const;
  return (
    <div className="mt-3 text-sm">
      {controls.map(([field, title, help]) => (
        <div
          key={field}
          className="flex items-start justify-between gap-4 border-t border-[var(--hud-border-soft)] py-3"
        >
          <div>
            <label htmlFor={field} className="font-medium">
              {title}
            </label>
            <p id={field + '-help'} className="text-muted-foreground mt-1 text-xs leading-5">
              {help}
            </p>
          </div>
          <Switch
            id={field}
            aria-describedby={field + '-help'}
            checked={options[field]}
            disabled={locked}
            onCheckedChange={(value) => configure({ ...options, [field]: value })}
          />
        </div>
      ))}
      {(options.autoSwitch || options.recoverOnRestart) && (
        <div className="space-y-2 rounded-lg bg-[var(--hud-panel-alt)] p-3 text-xs" role="status">
          <p>{t(`settings.recovery.status.${status?.state ?? 'checking'}`)}</p>
          {options.autoSwitch && target && status?.reason && (
            <p className="[overflow-wrap:anywhere]">
              {t('settings.recovery.next')} <strong>{accountIdentity(target)}</strong>
              {target.workspace?.title && ' · ' + target.workspace.title} —{' '}
              {t(`codex.recommend.reasons.${status.reason}`)}
            </p>
          )}
          {status?.needsReview && status.state !== 'review' && (
            <p>{t('settings.recovery.taskReview')}</p>
          )}
          {status?.needsReview && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void ipc.client.system.dismissRecovery()}
            >
              {t('settings.recovery.dismiss')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
