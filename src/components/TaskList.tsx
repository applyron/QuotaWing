import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Folder, MessageCircleQuestion, ListChecks } from 'lucide-react';
import { useAppConfig } from '@/hooks/useAppConfig';
import { ipc } from '@/ipc/manager';
import type { TaskSummary } from '@/types/desktop';

function decision(task: TaskSummary) {
  return ['both', 'question', 'approval'].includes(task.phase);
}
export function TaskList() {
  const { t } = useTranslation();
  const { config } = useAppConfig();
  const enabled = Boolean(config?.shared_desktop);
  const query = useQuery({
    queryKey: ['system', 'shared-desktop'],
    queryFn: () => ipc.client.system.desktopStatus(),
    enabled,
    refetchInterval: 2000,
  });
  const data = enabled && !query.isError ? query.data : undefined;
  const state = !enabled
    ? 'disabled'
    : query.isError
      ? 'failed'
      : data?.state === 'disabled'
        ? 'checking'
        : (data?.state ?? 'checking');
  const tasks =
    state === 'connected'
      ? [...(data?.tasks ?? [])].sort((a, b) => Number(decision(b)) - Number(decision(a)))
      : [];
  const recovery = data?.automation;
  return (
    <section
      className="operational-panel px-5 py-4 data-[urgent=true]:-order-1"
      data-testid="dashboard-tasks"
      data-urgent={!!data?.waiting || recovery?.needsReview}
    >
      <div className="flex items-center justify-between gap-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <ListChecks size={17} className="text-primary" />
          {t('dashboard.tasks.title')}
        </h2>
        {data?.waiting ? (
          <span className="text-xs font-semibold text-[var(--hud-warning)]">
            {t('dashboard.tasks.waiting', { count: data.waiting })}
          </span>
        ) : (
          <Link to="/settings" className="text-primary text-xs font-medium hover:underline">
            {t('dashboard.tasks.setup')}
          </Link>
        )}
      </div>
      <p className="text-muted-foreground mt-2 text-sm">
        {state === 'connected' && !tasks.length
          ? t('dashboard.tasks.empty')
          : t(`settings.desktop.${state}`, {
              loaded: data?.loaded,
              active: data?.active,
              waiting: data?.waiting,
            })}
      </p>
      {recovery && (state === 'connected' || recovery.needsReview) && (
        <p className="mt-2 text-sm" role="status">
          {t(`settings.recovery.status.${recovery.state}`)}
        </p>
      )}
      {recovery?.needsReview && recovery.state !== 'review' && (
        <p className="mt-2 text-sm">{t('settings.recovery.taskReview')}</p>
      )}
      {tasks.length > 0 && (
        <ul className="mt-3 max-h-60 divide-y overflow-auto border-t">
          {tasks.map((task, index) => (
            <li key={index} className="flex items-center justify-between gap-4 py-2 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <Folder size={15} aria-hidden className="text-muted-foreground shrink-0" />
                <bdi className="truncate" title={task.project}>
                  {task.project}
                </bdi>
              </span>
              <span
                className={`flex shrink-0 items-center gap-1 text-xs font-medium ${decision(task) ? 'text-[var(--hud-warning)]' : task.phase === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}
              >
                {task.progress && (
                  <span className="text-muted-foreground mr-2 tabular-nums">
                    {t('dashboard.tasks.progress', task.progress)}
                  </span>
                )}
                {decision(task) && <MessageCircleQuestion aria-hidden size={14} />}
                {t(`dashboard.tasks.${task.phase}`)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
