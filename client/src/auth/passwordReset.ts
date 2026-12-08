import type { AuthUser } from '@shared/types';

import { api } from '@/api/client';

/** Ask the server to email a reset link. Always resolves the same way for any address (it never says who has an account). */
export async function requestPasswordReset(email: string): Promise<void> {
  await api.post('/auth/forgot-password', { email });
}

/** Spend the emailed token and set a new password. Rejects with `{status: 410}` for a dead link. */
export async function submitPasswordReset(token: string, password: string): Promise<AuthUser> {
  const res = await api.post<{ user: AuthUser }>('/auth/reset-password', { token, password });
  return res.data.user;
}

/**
 * Read the token from the link's #fragment (`/reset-password#token=...`) and
 * take it OUT of the address bar. A fragment never goes to a server, so the
 * token stays out of access logs and the Referer header; clearing it keeps it
 * out of history and anything that reads the page's URL afterwards.
 */
export function takeResetToken(
  loc: Location = window.location,
  hist: History = window.history,
): string {
  const token = new URLSearchParams(loc.hash.replace(/^#/, '')).get('token') ?? '';
  if (loc.hash) hist.replaceState(hist.state, '', loc.pathname + loc.search);
  return token;
}
