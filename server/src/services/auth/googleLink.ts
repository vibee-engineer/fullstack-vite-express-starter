/**
 * googleLink.ts — turn a broker-vouched Google identity into this app's own
 * user and session.
 *
 * The one owner of: the (provider, sub) → User link, linking a Google sign-in
 * to an existing email + password account (Founding Dev design D16), and
 * making the builder the owner when they sign in with Google (D9, through
 * `markAddressVerified` / `grantOwnerIfProven` in ./index). googleSso.ts (the HTTP flow)
 * calls `signInWithGoogle` after a successful POST /token and must not repeat
 * any of this.
 *
 * Founding Dev only vouches for who the person is. Sessions stay this app's
 * own: the result is the same `SessionResult` login and register return.
 */

import { GoogleSignInError } from '@shared/googleSignIn';

import {
  EmailTakenError,
  getAuthRepository,
  type StoredUser,
} from '../../repositories/authRepository';
import { mayCreateAccount } from './access';
import {
  grantOwnerIfProven,
  issueSession,
  markAddressVerified,
  normalizeEmail,
  roleForNewUser,
  type SessionResult,
} from './index';

/** What the broker's POST /api/app-auth/token returns on 200 (MD-0002). */
export interface GoogleIdentity {
  /** Per-app, stable, opaque. Never the raw Google sub. */
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string | null;
  picture?: string | null;
}

const PROVIDER = 'google' as const;

/**
 * Find or create the user for this identity and start a session. The caller
 * sets the cookie with the existing `setSessionCookie`.
 *
 * 1. Already linked (provider, sub): that user, whatever their email is now.
 * 2. Not linked, an account has the same email: link it (D16). If that
 *    account's email was never proven, someone else may have registered with
 *    this person's address, so end all its sessions and remove its password
 *    first; the real owner can set one again by reset email. Either way Google
 *    has now proven the address, so it is marked verified.
 * 3. No account: create one with no password and the role `roleForNewUser`
 *    gives, then mark the address proven.
 * Every path ends with a proven address, so `grantOwnerIfProven` makes the
 * builder's account owner, however it was first created.
 */
export async function signInWithGoogle(identity: GoogleIdentity): Promise<SessionResult> {
  const sub = typeof identity.sub === 'string' ? identity.sub.trim() : '';
  const email = typeof identity.email === 'string' ? normalizeEmail(identity.email) : '';
  if (!sub || !email) throw new GoogleSignInError('sign_in_failed');
  // The broker refuses unverified addresses already. Linking by email on an
  // unproven address would hand over the account, so check again here.
  if (identity.email_verified !== true) throw new GoogleSignInError('sign_in_failed');

  const repo = getAuthRepository();
  let user = await repo.findUserByIdentity(PROVIDER, sub);
  if (!user) user = await linkByEmail(sub, email, identity.name ?? null);

  // A linked account's address was proven when it was linked.
  return issueSession(await grantOwnerIfProven(user));
}

/** Steps 2 and 3: link to the account with this email, or create one, then store the link. */
async function linkByEmail(sub: string, email: string, name: string | null): Promise<StoredUser> {
  const repo = getAuthRepository();
  let user = await repo.findUserByEmail(email);
  if (!user) {
    // Invite-only (D15): no row, no account. The builder's own addresses get in (proven by Google).
    if (!(await mayCreateAccount(email, { proven: true })))
      throw new GoogleSignInError('invite_required');
    try {
      user = await repo.createUser({
        email,
        name: name?.trim() || null,
        passwordHash: null,
        role: await roleForNewUser(),
      });
    } catch (err) {
      // A concurrent sign-in or register created it first: link to that one.
      if (!(err instanceof EmailTakenError)) throw err;
      user = await repo.findUserByEmail(email);
      if (!user) throw err;
    }
  }

  if (!user.emailVerifiedAt) {
    // D16, unverified: whoever holds a session or the password may not be this person.
    // Password FIRST, then the sessions: a password login can't create a session after the
    // sweep, and one already checking the old password is refused by login()'s re-check.
    if (user.passwordHash) await repo.setPasswordHash(user.id, null);
    await repo.deleteSessionsForUser(user.id);
    user = await markAddressVerified({ ...user, passwordHash: null });
  }

  const linkedUserId = await repo.linkIdentity({
    provider: PROVIDER,
    subject: sub,
    userId: user.id,
  });
  if (linkedUserId === user.id) return user;
  // Lost a race with a concurrent first sign-in for the same identity: use its user.
  const winner = await repo.findUserById(linkedUserId);
  if (!winner) throw new GoogleSignInError('sign_in_failed');
  return winner;
}
