/**
 * googleLink.ts — turn a broker-vouched Google identity into this app's own
 * user and session.
 *
 * The one owner of: the (provider, sub) → User link, linking a Google sign-in
 * to an existing email + password account (Founding Dev design D16), and
 * owner seeding from FDEV_OWNER_EMAIL / FDEV_OWNER_GOOGLE_EMAIL (D9).
 * googleSso.ts (the HTTP flow) calls `signInWithGoogle` after a successful
 * POST /token and must not repeat any of this.
 *
 * INTERFACE STUB: the body lands in M-001 T-004.2. The types and signature
 * are fixed so T-004.1 can build against them; tests there mock this module.
 */

import type { SessionResult } from './index';

/** What the broker's POST /api/app-auth/token returns on 200 (MD-0002). */
export interface GoogleIdentity {
  /** Per-app, stable, opaque. Never the raw Google sub. */
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string | null;
  picture?: string | null;
}

/**
 * Find or create the user for this identity and start a session.
 * Resolves the same `SessionResult` as login/register, so the caller sets
 * the cookie with the existing `setSessionCookie`.
 */
export async function signInWithGoogle(identity: GoogleIdentity): Promise<SessionResult> {
  void identity;
  throw new Error('signInWithGoogle: not implemented yet (M-001 T-004.2)');
}
