import { useState, type FormEvent } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useNavigate } from 'react-router-dom';

import type { ApiError } from '@/api/client';
import { submitPasswordReset, takeFragmentToken, useSetSession } from '@/auth';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SITE } from '@/config/site';

/**
 * /reset-password#token=...  — the page the emailed link opens.
 *
 * Public route: it goes OUTSIDE the AppShell layout route in App.tsx. The token
 * is read from the #fragment once and removed from the address bar; it is sent
 * in the request BODY. Nothing is spent when the page loads, so a mail scanner
 * that prefetches the link is harmless. On success the server has signed this
 * account out everywhere else and started a new session here.
 */
export function ResetPasswordPage() {
  // Lazy initializer: runs once, so a StrictMode double render can't read an
  // already-cleared fragment.
  const [token] = useState(() => takeFragmentToken());
  const setSession = useSetSession();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dead, setDead] = useState(!token);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = await submitPasswordReset(token, password);
      await setSession({ status: 'signedIn', user });
      navigate('/', { replace: true });
    } catch (err) {
      const e2 = err as Partial<ApiError>;
      if (e2.status === 410) setDead(true);
      else setError(e2.message ?? 'Something went wrong. Try again.');
      setBusy(false);
    }
  }

  return (
    <>
      <Helmet>
        <title>Choose a new password — {SITE.name}</title>
        <meta name="robots" content="noindex" />
        <meta name="referrer" content="no-referrer" />
      </Helmet>
      <AuthLayout
        google={false}
        title={dead ? 'This link has expired' : 'Choose a new password'}
        subtitle={
          dead
            ? 'Reset links work once and last an hour.'
            : 'You will be signed out everywhere else.'
        }
        footer={
          <Link to="/login" className="text-sm underline underline-offset-4">
            Back to sign in
          </Link>
        }
      >
        {dead ? (
          <p className="text-sm text-muted-foreground">
            Go back to sign in and choose &ldquo;Forgot your password?&rdquo; to get a new link.
          </p>
        ) : (
          <form onSubmit={onSubmit} className="space-y-3" aria-label="Choose a new password">
            <div className="space-y-1.5">
              <Label htmlFor="new-password">New password</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? 'Saving…' : 'Save password'}
            </Button>
          </form>
        )}
      </AuthLayout>
    </>
  );
}
