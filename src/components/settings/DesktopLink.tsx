import { automationOff, type Automation } from '@/types/config';
import { RecoverySettings } from './RecoverySettings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ipc } from '@/ipc/manager';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';

const key = ['system', 'shared-desktop'];
export function DesktopLink({
  enabled,
  options = automationOff,
  configure,
  saving,
  onChange,
}: {
  enabled: boolean;
  options?: Automation;
  configure: (options: Automation) => void;
  saving: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { data, isError } = useQuery({
    queryKey: key,
    enabled,
    queryFn: () => ipc.client.system.desktopStatus(),
    refetchInterval: 2000,
    staleTime: 0,
  });
  const launch = useMutation({
    mutationFn: () => ipc.client.system.launchDesktop(),
    onSuccess: (result) => cache.setQueryData(key, result),
  });
  const state = enabled
    ? isError || launch.isError
      ? 'failed'
      : data?.state === 'disabled'
        ? 'checking'
        : (data?.state ?? 'checking')
    : 'disabled';
  return (
    <div className="border-t border-[var(--hud-border-soft)] py-3" data-testid="desktop-link">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor="desktop-link" className="text-sm font-medium">
          {t('settings.desktop.title')}
        </label>
        <Switch
          id="desktop-link"
          checked={enabled}
          disabled={saving || launch.isPending}
          onCheckedChange={onChange}
        />
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm" role="status">
          {t(`settings.desktop.${state}`, { ...data })}
          {enabled && data?.version && (
            <span className="ml-2 whitespace-nowrap">Codex {data.version}</span>
          )}
        </p>
        {enabled && (state === 'failed' || (state === 'ready' && data?.setupIssue)) && (
          <Button
            size="sm"
            variant="outline"
            disabled={launch.isPending}
            onClick={() => launch.mutate()}
          >
            {t('settings.desktop.launch')}
          </Button>
        )}
      </div>
      {enabled && data?.setupIssue && (
        <p role="alert" className="text-xs">
          {t('settings.desktop.setupIssue')}
        </p>
      )}
      <RecoverySettings
        options={options}
        configure={configure}
        saving={saving}
        status={enabled ? data?.automation : undefined}
      />
    </div>
  );
}
