import { useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/use-toast';
import { listActivityEvents } from '@/actions/operations';
import { openDiagnostics } from '@/actions/system';
import type { ActivityEvent, ActivityEventCategory } from '@/types/operations';
import { getLocalizedErrorMessage } from '@/utils/errorMessages';
import { activityText } from '@/localization/activity';
import { Skeleton } from '@/components/ui/skeleton';

const ACTIVITY_QUERY_KEY = ['operations', 'activity'] as const;
const ACTIVITY_PAGE_SIZE = 50;
type ActivityFilter = 'all' | ActivityEventCategory;

function formatTimestamp(timestamp: number, language: string): string {
  return new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp);
}

function getOutcomeVariant(
  outcome: ActivityEvent['outcome'],
): 'default' | 'secondary' | 'destructive' {
  if (outcome === 'failure') {
    return 'destructive';
  }

  return outcome === 'success' ? 'default' : 'secondary';
}

function getCategoryLabel(
  t: ReturnType<typeof useTranslation>['t'],
  category: ActivityEventCategory,
): string {
  return t(`settings.operations.activity.categories.${category}`);
}

export function OperationsSettingsTab() {
  const { t, i18n } = useTranslation();
  const { toast } = useToast();
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const selectedCategories = useMemo(
    () => (activityFilter === 'all' ? undefined : [activityFilter]),
    [activityFilter],
  );
  const activityQuery = useInfiniteQuery({
    queryKey: [...ACTIVITY_QUERY_KEY, activityFilter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      listActivityEvents({
        limit: ACTIVITY_PAGE_SIZE,
        offset: pageParam,
        categories: selectedCategories,
      }),
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    staleTime: 5_000,
  });
  const events = activityQuery.data?.pages.flatMap((page) => page.events) ?? [];

  const handleOpenDiagnostics = async () => {
    try {
      await openDiagnostics();
    } catch (error) {
      toast({
        title: t('action.openDiagnostics'),
        description: getLocalizedErrorMessage(error, t),
        variant: 'destructive',
      });
    }
  };

  return (
    <section className="operational-panel overflow-hidden">
      <div className="border-b border-[var(--hud-border-soft)] px-5 py-4">
        <h2 className="text-base leading-6 font-semibold">
          {t('settings.operations.activity.title')}
        </h2>
        <p className="text-muted-foreground mt-0.5 text-xs">
          {t('settings.operations.activity.description')}
        </p>
      </div>
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap gap-2">
          {(['all', 'codex', 'operations'] as const).map((filter) => (
            <Button
              key={filter}
              variant={activityFilter === filter ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={activityFilter === filter}
              onClick={() => setActivityFilter(filter)}
            >
              {filter === 'all'
                ? t('settings.operations.activity.categories.all')
                : getCategoryLabel(t, filter)}
            </Button>
          ))}

          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => void handleOpenDiagnostics()}
          >
            <FolderOpen className="h-4 w-4" />
            {t('action.openDiagnostics')}
          </Button>
        </div>

        {activityQuery.isLoading ? (
          <div className="space-y-2" aria-label={t('settings.operations.activity.loading')}>
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : null}

        {activityQuery.isError ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>{getLocalizedErrorMessage(activityQuery.error, t)}</p>
            <Button
              variant="outline"
              disabled={activityQuery.isFetching}
              onClick={() =>
                void (activityQuery.isFetchNextPageError
                  ? activityQuery.fetchNextPage()
                  : activityQuery.refetch())
              }
            >
              {t('action.retry')}
            </Button>
          </div>
        ) : null}

        {activityQuery.isSuccess && events.length === 0 ? (
          <div className="text-muted-foreground rounded-lg border border-dashed px-4 py-6 text-sm">
            {t('settings.operations.activity.empty')}
          </div>
        ) : null}

        <div className="relative space-y-0 before:absolute before:top-3 before:bottom-3 before:left-[7px] before:w-px before:bg-[var(--hud-border-soft)]">
          {events.map((event) => {
            const { title, detail, account } = activityText(event, t);
            return (
              <div
                key={event.id}
                className="relative grid grid-cols-[16px_1fr] gap-3 py-3"
                data-testid={`activity-event-${event.id}`}
              >
                <span
                  className={`relative z-10 mt-1.5 h-3.5 w-3.5 rounded-full border-2 border-[var(--hud-panel)] ${event.outcome === 'failure' ? 'bg-destructive' : event.outcome === 'success' ? 'bg-primary' : 'bg-[var(--hud-info)]'}`}
                />
                <div className="min-w-0 border-b border-[var(--hud-border-soft)] pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{getCategoryLabel(t, event.category)}</Badge>
                    <Badge variant={getOutcomeVariant(event.outcome)}>
                      {t(`settings.operations.activity.outcomes.${event.outcome}`)}
                    </Badge>
                    <div className="text-muted-foreground ml-auto text-xs tabular-nums">
                      {formatTimestamp(event.occurredAt, i18n.language)}
                    </div>
                  </div>
                  <div className="text-foreground mt-2 text-sm font-medium">{title}</div>
                  {detail && <div className="text-muted-foreground mt-1 text-sm">{detail}</div>}
                  {account && (
                    <div className="text-muted-foreground mt-1 text-xs [overflow-wrap:anywhere]">
                      {account}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {activityQuery.hasNextPage && !activityQuery.isError ? (
          <Button
            variant="outline"
            disabled={activityQuery.isFetching}
            onClick={() => void activityQuery.fetchNextPage()}
          >
            {activityQuery.isFetchingNextPage
              ? t('settings.operations.activity.loading')
              : t('settings.operations.activity.loadMore')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
