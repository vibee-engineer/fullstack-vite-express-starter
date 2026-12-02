import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useRevalidator } from 'react-router-dom';

import { AUTH_MODE } from '@/config/site';
import { setDemoSignedOut } from './demo';
import { SESSION_KEY, type Session } from './session';

/**
 * The one way to sign in or out. Returns `setSession(session)`.
 *
 * Signing out clears the WHOLE query cache first, so the next person on a
 * shared device never sees the previous user's data. Then the session is set
 * and the router revalidates, so guarded routes redirect (or open) at once.
 *
 * Order for sign-out: call the logout request first, then sign out locally with
 * this. Skip the request and the server cookie survives, so a reload signs the
 * user straight back in.
 */
export function useSetSession() {
  const queryClient = useQueryClient();
  const { revalidate } = useRevalidator();
  return useCallback(
    async (session: Session) => {
      if (session.status === 'signedOut') queryClient.clear();
      if (AUTH_MODE === 'demo') setDemoSignedOut(session.status === 'signedOut');
      queryClient.setQueryData(SESSION_KEY, session);
      await revalidate();
    },
    [queryClient, revalidate],
  );
}
