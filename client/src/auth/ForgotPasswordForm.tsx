import { useState, type FormEvent } from 'react';

import type { ApiError } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { requestPasswordReset } from './passwordReset';

/**
 * "Forgot your password?" — drop this under the login form. It asks for an
 * email and says the same thing whether or not an account exists (the server
 * answers the same 202 either way), so it can't be used to find out who has one.
 */
export function ForgotPasswordForm({ defaultEmail = '' }: { defaultEmail?: string }) {
  const [email, setEmail] = useState(defaultEmail);
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setState('sending');
    setError(null);
    try {
      await requestPasswordReset(email.trim());
      setState('sent');
    } catch (err) {
      // Only a rate limit or a network failure gets here; both are worth showing.
      setError((err as Partial<ApiError>).message ?? 'Something went wrong. Try again.');
      setState('idle');
    }
  }

  if (state === 'sent') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        If that address has an account, we&apos;ve emailed it a link to choose a new password. It
        can take a minute to arrive.
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-3" aria-label="Reset your password">
      <div className="space-y-1.5">
        <Label htmlFor="forgot-email">Email</Label>
        <Input
          id="forgot-email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="w-full" disabled={state === 'sending'}>
        {state === 'sending' ? 'Sending…' : 'Email me a reset link'}
      </Button>
    </form>
  );
}
