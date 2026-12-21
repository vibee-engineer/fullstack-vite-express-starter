import { useEffect, useState } from 'react';

import {
  GOOGLE_ERROR_PARAM,
  GOOGLE_SIGN_IN_ERRORS,
  GOOGLE_START_PATH,
  googleSignInErrorCode,
} from '@shared/googleSignIn';

import { Button } from '@/components/ui/button';
import { fetchProviders } from './providers';

/** Google's "G", as its brand guidelines ask for on a sign-in button. */
function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="mr-2 h-4 w-4">
      <path
        fill="#EA4335"
        d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"
      />
      <path
        fill="#FBBC05"
        d="M10.5 28.7c-.5-1.5-.8-3-.8-4.7s.3-3.2.8-4.7l-7.9-6.1C.9 16.4 0 20.1 0 24s.9 7.6 2.6 10.8l7.9-6.1z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"
      />
    </svg>
  );
}

/**
 * "Continue with Google" for the sign-in page, plus the plain message when a
 * Google attempt came back with `?google_error=<code>` (see @shared/googleSignIn).
 *
 * The button only appears once the server says Google is on
 * (GET /api/auth/providers), so an app without it shows nothing. It opens
 * sign-in TOP-LEVEL: Google refuses to render inside the preview's iframe, so
 * inside a frame it opens a new tab, and on its own it is a full-page redirect.
 * AuthLayout renders this; a page rarely needs to.
 *
 * `separated` puts an "or" rule above it, for use under an email + password form.
 */
export function GoogleSignIn({ separated = false }: { separated?: boolean }) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchProviders().then(
      (p) => alive && setEnabled(p.google),
      () => undefined, // can't tell: leave it off, the form still works
    );
    return () => {
      alive = false;
    };
  }, []);

  const raw = new URLSearchParams(window.location.search).get(GOOGLE_ERROR_PARAM);
  const error = raw ? GOOGLE_SIGN_IN_ERRORS[googleSignInErrorCode(raw)] : null;
  const framed = window.self !== window.top;

  if (!enabled && !error) return null;
  return (
    <div className={separated && enabled ? 'mt-6 space-y-4' : 'space-y-4'}>
      {error ? (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {enabled ? (
        <>
          {separated ? (
            <div className="flex items-center gap-3 text-xs uppercase text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              or
              <span className="h-px flex-1 bg-border" />
            </div>
          ) : null}
          <Button asChild variant="outline" className="w-full">
            <a href={GOOGLE_START_PATH} {...(framed ? { target: '_blank', rel: 'noopener' } : {})}>
              <GoogleMark />
              Continue with Google
            </a>
          </Button>
        </>
      ) : null}
    </div>
  );
}
