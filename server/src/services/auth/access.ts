/**
 * access.ts — who may sign in with Google, and how an owner invites someone
 * (D15, MD-0006).
 *
 * The one owner of the invite-only rule:
 *   - the setting `signInAccess`: `anyone` (the default) or `invite_only`. It is the
 *     app's own data (no env var). The agent sets the default at build time by
 *     editing SIGN_IN_ACCESS_DEFAULT; once the owner changes it on the admin page
 *     (PUT /api/auth/access) the stored value wins.
 *   - an invite is a user row with an email and no password (`createInvite`).
 *   - `mayCreateAccount`: the one yes/no googleLink asks before it creates a
 *     user (and POST /api/auth/register asks it too). Invite-only refuses an
 *     address with no row; the builder's own addresses get in when proven (Google). A row that already exists is
 *     never asked about: an invited person, or anyone who signed in before the
 *     owner switched to invite-only, still signs in.
 */

import { SignInAccessSchema } from '@shared/schemas/auth';
import type { SignInAccess } from '@shared/types';

import { googleSignInEnabled } from '../../env';
import { getAuthRepository, type StoredUser } from '../../repositories/authRepository';
import { isOwnerEmail, normalizeEmail } from './index';

/** What a new app starts with. The agent edits this line when the builder asks for invite-only. */
export const SIGN_IN_ACCESS_DEFAULT: SignInAccess = 'anyone';

const SETTING_KEY = 'signInAccess';

/** The current setting. A missing or unreadable stored value is the default, never an error. */
export async function signInAccess(): Promise<SignInAccess> {
  const stored = SignInAccessSchema.safeParse(await getAuthRepository().getSetting(SETTING_KEY));
  return stored.success ? stored.data : SIGN_IN_ACCESS_DEFAULT;
}

export async function setSignInAccess(access: SignInAccess): Promise<SignInAccess> {
  await getAuthRepository().setSetting(SETTING_KEY, access);
  return access;
}

/**
 * May this address get a NEW user row (a Google sign-in with no row, or a
 * password registration)? The one yes/no for both.
 *
 * `proven`: the address was verified by whoever vouches for it (Google, through
 * the broker). Only a proven builder address skips invite-only.
 *
 * The setting only means something while Google sign-in is on: the builder's
 * addresses are known only then, and with it off a fresh app whose default is
 * `invite_only` would have nobody who could ever register as its first owner.
 */
export async function mayCreateAccount(
  email: string,
  { proven }: { proven: boolean },
): Promise<boolean> {
  if (!googleSignInEnabled()) return true;
  // The builder's addresses are public, so the exemption needs proof: a password
  // form proves nothing, and a stranger typing the builder's address must not
  // get a session. A Google sign-in proves it (email_verified is checked first).
  if (proven && isOwnerEmail(email)) return true;
  return (await signInAccess()) === 'anyone';
}

/**
 * Invite an address: a `staff` row with no password, which the Google callback
 * then signs in. Throws `EmailTakenError` when the address already has a row.
 */
export async function createInvite(email: string): Promise<StoredUser> {
  return getAuthRepository().createUser({
    email: normalizeEmail(email),
    name: null,
    passwordHash: null,
    role: 'staff',
  });
}
