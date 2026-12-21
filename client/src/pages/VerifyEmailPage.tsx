import { useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';

import type { ApiError } from '@/api/client';
import { submitEmailVerification, takeFragmentToken } from '@/auth';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { SITE } from '@/config/site';

type Phase = 'ready' | 'busy' | 'done' | 'dead';

/**
 * /verify-email#token=...  — the page the confirmation email opens.
 *
 * Public route, outside the AppShell layout (see App.tsx). Same rules as the
 * reset page: the token is read from the #fragment once and removed from the
 * address bar, nothing is spent when the page loads (a mail scanner that
 * prefetches the link is harmless), and the token goes in the request BODY
 * only when the person presses the button.
 */
export function VerifyEmailPage() {
  // Lazy initializer: runs once, so a StrictMode double render can't read an already-cleared fragment.
  const [token] = useState(() => takeFragmentToken());
  const [phase, setPhase] = useState<Phase>(token ? 'ready' : 'dead');
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setPhase('busy');
    setError(null);
    try {
      await submitEmailVerification(token);
      setPhase('done');
    } catch (err) {
      const e = err as Partial<ApiError>;
      if (e.status === 410) {
        setPhase('dead');
      } else {
        setError(e.message ?? 'Something went wrong. Try again.');
        setPhase('ready');
      }
    }
  }

  return (
    <>
      <Helmet>
        <title>Confirm your email — {SITE.name}</title>
        <meta name="robots" content="noindex" />
        <meta name="referrer" content="no-referrer" />
      </Helmet>
      <AuthLayout
        google={false}
        title={
          phase === 'done'
            ? 'Your email is confirmed'
            : phase === 'dead'
              ? 'This link has expired'
              : 'Confirm your email'
        }
        subtitle={phase === 'dead' ? 'Confirmation links work once and last a day.' : undefined}
        footer={
          <Link to="/login" className="text-sm underline underline-offset-4">
            {phase === 'done' ? 'Continue to sign in' : 'Back to sign in'}
          </Link>
        }
      >
        {phase === 'done' ? (
          <p role="status" className="text-sm text-muted-foreground">
            Thanks. You can sign in now.
          </p>
        ) : phase === 'dead' ? (
          <p className="text-sm text-muted-foreground">
            This link is no longer valid. Use Forgot password on the sign-in page to get a new link.
          </p>
        ) : (
          <div className="space-y-3">
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <Button className="w-full" onClick={confirm} disabled={phase === 'busy'}>
              {phase === 'busy' ? 'Confirming…' : 'Confirm my email'}
            </Button>
          </div>
        )}
      </AuthLayout>
    </>
  );
}
