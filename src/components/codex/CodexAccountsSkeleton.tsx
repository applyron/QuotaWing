import { Skeleton } from '@/components/ui/skeleton';
import { useTranslation } from 'react-i18next';

export function CodexAccountsSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="space-y-4" aria-label={t('accounts.loading')} aria-busy="true">
      <p className="text-muted-foreground text-sm" role="status">
        {t('accounts.loading')}
      </p>
      <Skeleton className="h-24 rounded-xl" />
      <div className="operational-panel space-y-3 p-4">
        <Skeleton className="h-10 w-full" />
        {Array.from({ length: 5 }).map((_, index) => (
          <Skeleton key={index} className="h-14 w-full" />
        ))}
      </div>
    </div>
  );
}
