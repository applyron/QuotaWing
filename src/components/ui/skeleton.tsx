import { cn } from '@/lib/utils';

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'motion-shimmer relative overflow-hidden rounded-md bg-[var(--hud-neutral-soft-bg)]',
        'after:absolute after:inset-0 after:translate-x-[-100%] after:animate-[shimmer_1.6s_infinite] after:bg-gradient-to-r after:from-transparent after:via-white/35 after:to-transparent dark:after:via-white/8',
        className,
      )}
    />
  );
}
