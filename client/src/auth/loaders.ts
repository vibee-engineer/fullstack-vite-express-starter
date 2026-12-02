import { redirect, type LoaderFunctionArgs } from 'react-router-dom';

import { queryClient } from '@/lib/query-client';
import { sessionQuery } from './session';

/** Only same-site paths: never follow a `from` that leaves the app. */
function safePath(from: string | null): string | null {
  return from && from.startsWith('/') && !from.startsWith('//') && !from.includes('\\')
    ? from
    : null;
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
    throw redirect(safePath(new URL(request.url).searchParams.get('from')) ?? '/');
  }
  return null;
}
