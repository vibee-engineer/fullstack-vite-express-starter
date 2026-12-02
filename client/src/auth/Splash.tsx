import { Brand } from '@/components/layout/Brand';

/** Milliseconds a fast session check can take before anything is drawn (see .splash-mark). */
export const SPLASH_DELAY_MS = 250;

/**
 * Neutral splash: the brand mark on the background colour, no navigation, no
 * account, no data. Shown by the root route's `hydrateFallbackElement` while the
 * first loader (the session check) runs. The mark appears only after a short
 * delay (CSS only, so it is StrictMode-safe): a fast check shows just the
 * background colour, which matches the blank page before JS, so nothing blinks.
 */
export function Splash() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="flex min-h-dvh items-center justify-center bg-background text-foreground"
    >
      <div className="splash-mark" style={{ animationDelay: `${SPLASH_DELAY_MS}ms` }}>
        <Brand plain className="text-xl" />
      </div>
    </div>
  );
}
