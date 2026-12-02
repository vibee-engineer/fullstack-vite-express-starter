import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * PageHeader — the title block at the top of a content view: heading, optional
 * description, and a right-aligned actions slot. Standardized so every page in
 * an app shares one header rhythm instead of each hand-rolling a different one.
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        <h1 className="text-balance break-words text-xl font-semibold tracking-tight sm:text-2xl">
          {title}
        </h1>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}
