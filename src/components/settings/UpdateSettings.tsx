import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { ipc } from '@/ipc/manager';
import type { UpdateCommand } from '@/types/update';

const key = ['system', 'update'];
export function UpdateSettings() {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const status = useQuery({
    queryKey: key,
    queryFn: () => ipc.client.system.update('status'),
    refetchInterval: ({ state }) =>
      ['checking', 'downloading', 'waitingForAccount', 'installing'].includes(
        state.data?.state ?? '',
      )
        ? 750
        : 15000,
  });
  const action = useMutation({
    mutationFn: (command: UpdateCommand) => ipc.client.system.update(command),
    onSuccess: (data) => cache.setQueryData(key, data),
  });
  const { version, percent } = status.data ?? {};
  const state = action.isError || status.isError ? 'failed' : (status.data?.state ?? 'idle');
  const installing = state === 'waitingForAccount' || state === 'installing';
  const command =
    state === 'available'
      ? 'download'
      : state === 'ready' || state === 'busy' || installing
        ? 'install'
        : state === 'downloading'
          ? 'cancel'
          : 'check';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
      <div className="min-w-0 flex-1 text-sm" role="status">
        {t(`settings.update.${state}`, { version, percent })}
        {state === 'downloading' && (
          <progress
            className="mt-1 block w-full"
            max={100}
            value={percent}
            aria-label={t('settings.update.download')}
          />
        )}
      </div>
      <Button
        size="sm"
        variant={command === 'download' || command === 'install' ? 'default' : 'outline'}
        disabled={action.isPending || state === 'checking' || installing || state === 'unsupported'}
        onClick={() => action.mutate(command)}
      >
        {t(`settings.update.${command}`)}
      </Button>
    </div>
  );
}
