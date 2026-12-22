import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  GOOGLE_ERROR_PARAM,
  GOOGLE_SIGN_IN_COPY,
  GOOGLE_SIGN_IN_ERRORS,
  GOOGLE_START_PATH,
  googleSignInErrorCode,
} from '@shared/googleSignIn';

import { Button } from '@/components/ui/button';
import { queryClient } from '@/lib/query-client';
import { fetchProviders } from './providers';
import { sessionQuery } from './session';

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
 * The button's own classes, so the reserved space and the real button cannot drift apart. h-11 (44px), not
 * the Button's default h-10: end users tap this on phones, and 44px is the minimum touch target.
 */
const BUTTON_CLASS = 'w-full h-11';

/**
 * The block under the form: an "or" rule, the button, and the line saying who handles
 * sign-in. `ghost` renders the SAME markup invisibly while we ask the server whether
 * Google is on, so nothing below it moves when the real block replaces it (DR4). The
 * ghost has no words and nothing to focus or click.
 */
function Block({
  ghost,
  separated,
  framed,
  onStart,
}: {
  ghost: boolean;
  separated: boolean;
  framed: boolean;
  onStart: () => void;
}) {
  const hidden = ghost ? 'invisible' : '';
  return (
    <div
      className="space-y-4"
      {...(ghost ? { 'aria-hidden': true, 'data-testid': 'google-signin-placeholder' } : {})}
    >
      {separated ? (
        <div
          className={`flex items-center gap-3 text-xs uppercase text-muted-foreground ${hidden}`}
        >
          <span className="h-px flex-1 bg-border" />
          {ghost ? '\u00a0' : 'or'}
          <span className="h-px flex-1 bg-border" />
        </div>
      ) : null}
      {ghost ? (
        <Button asChild variant="outline" className={`${BUTTON_CLASS} ${hidden}`}>
          <span>{'\u00a0'}</span>
        </Button>
      ) : (
        <Button asChild variant="outline" className={BUTTON_CLASS}>
          <a
            href={GOOGLE_START_PATH}
            onClick={onStart}
            {...(framed ? { target: '_blank', rel: 'noopener' } : {})}
          >
            <GoogleMark />
            Continue with Google
          </a>
        </Button>
      )}
      <p className={`text-center text-xs text-muted-foreground ${hidden}`}>
        {ghost ? '\u00a0' : GOOGLE_SIGN_IN_COPY.handledBy}
      </p>
    </div>
  );
}

/**
 * "Continue with Google" for the sign-in page, plus the plain message when a
 * Google attempt came back with `?google_error=<code>` (see @shared/googleSignIn).
 *
 * The button only appears once the server says Google is on
 * (GET /api/auth/providers). While that is pending its space is reserved, and if the
 * answer is "off" (or the call fails) the block collapses to nothing. It opens
 * sign-in TOP-LEVEL: Google refuses to render inside the preview's iframe, so
 * inside a frame it opens a new tab, and on its own it is a full-page redirect.
 *
 * In a frame, after the click, the page says to finish in the new tab and checks the
 * session again when the person comes back (window focus, tab visible) with the
 * app's one session probe; signed in goes to `/`. The frame may never see the new
 * tab's cookie (a partitioned cookie on a different site), so a re-check that still
 * finds nobody adds a link to open the app in its own tab.
 *
 * AuthLayout renders this; a page rarely needs to. `separated` puts an "or" rule
 * above the button, for use under an email + password form.
 */
export function GoogleSignIn({ separated = false }: { separated?: boolean }) {
  const [providers, setProviders] = useState<'pending' | 'on' | 'off'>('pending');
  const [waiting, setWaiting] = useState(false); // framed, and the new tab is open
  const [stillOut, setStillOut] = useState(false); // we looked again and nobody is signed in
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    fetchProviders().then(
      (p) => alive && setProviders(p.google ? 'on' : 'off'),
      () => alive && setProviders('off'), // can't tell: leave it off, the form still works
    );
    return () => {
      alive = false;
    };
  }, []);

  const framed = window.self !== window.top;

  // Back from the new tab: look at the session again. fetchQuery shares one request
  // between overlapping calls, so two quick focus events are still one probe.
  const recheck = useCallback(async () => {
    try {
      // A real probe (not the cached answer), and no retry backoff while someone waits.
      const session = await queryClient.fetchQuery({ ...sessionQuery, staleTime: 0, retry: false });
      if (session.status === 'signedIn') navigate('/', { replace: true });
      else setStillOut(true);
    } catch {
      setStillOut(true); // a failed check is not "signed in"
    }
  }, [navigate]);

  useEffect(() => {
    if (!waiting) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void recheck();
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [waiting, recheck]);

  const raw = new URLSearchParams(window.location.search).get(GOOGLE_ERROR_PARAM);
  const error = raw ? GOOGLE_SIGN_IN_ERRORS[googleSignInErrorCode(raw)] : null;

  if (providers === 'off' && !error) return null;
  return (
    <div className={separated && providers !== 'off' ? 'mt-6 space-y-4' : 'space-y-4'}>
      {error ? (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {providers !== 'off' ? (
        <Block
          ghost={providers === 'pending'}
          separated={separated}
          framed={framed}
          onStart={() => framed && setWaiting(true)}
        />
      ) : null}
      {waiting ? (
        <div role="status" className="space-y-1 text-center text-sm text-muted-foreground">
          <p>{GOOGLE_SIGN_IN_COPY.finishInNewTab}</p>
          {stillOut ? (
            <p>
              {GOOGLE_SIGN_IN_COPY.stillSignedOut}{' '}
              <a
                href={window.location.origin}
                target="_blank"
                rel="noopener"
                className="underline underline-offset-2"
              >
                {GOOGLE_SIGN_IN_COPY.openApp}
              </a>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
