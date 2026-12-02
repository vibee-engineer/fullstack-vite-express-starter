import { queryOptions } from '@tanstack/react-query';
import type { AuthUser } from '@shared/types';

import { api, type ApiError } from '@/api/client';
import { AUTH_MODE } from '@/config/site';
import { DEMO_USER, isDemoSignedOut } from './demo';

/**
 * The ONE owner of "who is signed in". Three states: not known yet (the router
 * holds the route's loader; nothing renders), signed in, signed out. Everything
 * else in the app reads the session through `useSession()` or the loaders in
 * ./loaders — never by calling /api/auth/me itself (lint-enforced).
 */
export type Session = { status: 'signedIn'; user: AuthUser } | { status: 'signedOut' };

export const SESSION_KEY = ['session'] as const;

async function fetchSession(): Promise<Session> {
  if (AUTH_MODE === 'demo') {
    return isDemoSignedOut() ? { status: 'signedOut' } : { status: 'signedIn', user: DEMO_USER };
  }
  try {
    const res = await api.get<{ user: AuthUser }>('/auth/me');
    return { status: 'signedIn', user: res.data.user };
  } catch (err) {
    if ((err as Partial<ApiError> | null)?.status === 401) return { status: 'signedOut' };
    throw err; // 5xx / network: the route's error element, never app chrome
  }
}

export const sessionQuery = queryOptions({
  queryKey: SESSION_KEY,
  queryFn: fetchSession,
});
