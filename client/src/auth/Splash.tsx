import { Brand } from '@/components/layout/Brand';

/**
 * Neutral splash: the brand mark on the background colour, no navigation, no
 * account, no data. Shown by the root route's `hydrateFallbackElement` while the
 * first loader (the session check) runs.
 */
export function Splash() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex min-h-screen items-center justify-center bg-background text-foreground"
    >
      <Brand plain className="text-xl" />
    </div>
  );
}
