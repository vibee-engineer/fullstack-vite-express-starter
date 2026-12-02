import { useQuery } from '@tanstack/react-query';

import { sessionQuery, type Session } from './session';

/**
 * The signed-in state for components that show the user. Inside a route guarded
 * by `requireSession` the status is never 'unknown' (the loader already
 * resolved it); 'unknown' exists only for code outside a guarded route.
 */
export function useSession(): Session | { status: 'unknown' } {
  const { data } = useQuery(sessionQuery);
  return data ?? { status: 'unknown' };
}
