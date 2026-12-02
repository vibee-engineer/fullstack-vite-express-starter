import { redirect, type LoaderFunctionArgs } from 'react-router-dom';

import { queryClient } from '@/lib/query-client';
import { sessionQuery } from './session';

/**
 * Only same-site paths. Resolve like a browser would (it drops tabs and
 * newlines, so '/\t/evil.example' becomes '//evil.example') and require the
 * same origin.
 */
function safePath(from: string | null, origin: string): string | null {
  if (!from || !from.startsWith('/')) return null;
  try {
    const url = new URL(from, origin);
    return url.origin === origin && url.pathname.startsWith('/')
      ? url.pathname + url.search + url.hash
      : null;
  } catch {
    return null;
  }
}

/**
 * Loader for a protected layout route. The router renders nothing of the route
 * until this resolves, so no chrome can show while the session is unknown.
 * Signed out → /login?from=<where they were going>. A failed check throws to
 * the route's error element.
 */
export async function requireSession({ request }: LoaderFunctionArgs) {
  const session = await queryClient.ensureQueryData(sessionQuery);
  if (session.status === 'signedOut') {
    const url = new URL(request.url);
    throw redirect(`/login?from=${encodeURIComponent(url.pathname + url.search)}`);
  }
  return null;
}

/** Loader for sign-in pages: already signed in → back to `from`, else home. */
export async function publicOnly({ request }: LoaderFunctionArgs) {
  const session = await queryClient.ensureQueryData(sessionQuery);
  if (session.status === 'signedIn') {
    const url = new URL(request.url);
    throw redirect(safePath(url.searchParams.get('from'), url.origin) ?? '/');
  }
  return null;
}
