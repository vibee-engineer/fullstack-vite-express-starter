import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { SITE } from '@/config/site';
import { cn } from '@/lib/utils';

/**
 * Brand wordmark — links home. `icon` is an optional leading mark. `plain`
 * renders the mark without the link (for screens that must offer no navigation,
 * e.g. the session splash).
 */
export function Brand({
  className,
  icon,
  plain,
}: {
  className?: string;
  icon?: ReactNode;
  plain?: boolean;
}) {
  const classes = cn(
    'flex items-center gap-2 font-heading font-semibold tracking-tight',
    className,
  );
  const mark = (
    <>
      {icon}
      <span className="truncate">{SITE.name}</span>
    </>
  );
  if (plain) return <div className={classes}>{mark}</div>;
  return (
    <Link to="/" className={classes}>
      {mark}
    </Link>
  );
}
