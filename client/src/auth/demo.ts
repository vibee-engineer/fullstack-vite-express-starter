import type { AuthUser } from '@shared/types';

/**
 * The demo persona and its "signed out" flag. Used only when AUTH_MODE is
 * 'demo' (see @/config/site): the session is read from this browser
 * synchronously, so a demo never waits on a network call.
 */
const SIGNED_OUT_KEY = 'demo-signed-out';

export const DEMO_USER: AuthUser = {
  id: 'demo-user',
  email: 'demo@example.com',
  name: 'Demo User',
  role: 'owner',
};

export function isDemoSignedOut(): boolean {
  try {
    return localStorage.getItem(SIGNED_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

/** Sign the demo persona out (true) or back in (false). */
export function setDemoSignedOut(signedOut: boolean): void {
  try {
    if (signedOut) localStorage.setItem(SIGNED_OUT_KEY, '1');
    else localStorage.removeItem(SIGNED_OUT_KEY);
  } catch {
    /* storage blocked: the demo stays signed in */
  }
}
