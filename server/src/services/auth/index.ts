/**
 * auth service — register / login / session verify / logout.
 *
 * Pure orchestration over `authRepository` + `password.ts`. No Express, no DB
 * driver, no cookie handling — those live in the route and middleware layers,
 * so this file is unit-testable against the in-memory repository.
 *
 * Session model: a random opaque token (not a JWT) stored server-side. That
 * makes logout a real revocation (delete the row) and keeps the client dumb —
 * it just carries an httpOnly cookie it cannot read.
 */

import type { AuthUser, Login, Register, UserRole } from '@shared/types';
import { env, googleSignInEnabled, requireVerifiedEmail } from '../../env';
import {
  EmailTakenError,
  getAuthRepository,
  type AuthRepository,
  type StoredUser,
} from '../../repositories/authRepository';
import { hashPassword, newSessionToken, verifyPassword } from './password';

export { EmailTakenError };

/** Thrown by `login` when the password is right but the address is unconfirmed and AUTH_REQUIRE_VERIFIED_EMAIL is on. */
export class EmailNotVerifiedError extends Error {
  constructor() {
    super('EMAIL_NOT_VERIFIED');
    this.name = 'EmailNotVerifiedError';
  }
}

/** How long a session lives. 30 days — long enough that owners rarely re-login. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface SessionResult {
  user: AuthUser;
  token: string;
  expiresAt: Date;
  /** Set (with no session issued) when AUTH_REQUIRE_VERIFIED_EMAIL is on: the person must confirm their email first. */
  verificationRequired?: boolean;
}

/** Normalize an email for storage + lookup: trim + lowercase. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The builder's addresses, normalized: Founding Dev names them as this app's
 * owner (FDEV_OWNER_EMAIL, plus FDEV_OWNER_GOOGLE_EMAIL when it differs).
 * Empty while "Continue with Google" is off.
 */
export function ownerEmails(): Set<string> {
  if (!googleSignInEnabled()) return new Set();
  return new Set(
    [env.FDEV_OWNER_EMAIL, env.FDEV_OWNER_GOOGLE_EMAIL]
      .map((e) => normalizeEmail(e ?? ''))
      .filter(Boolean),
  );
}

/** True when Founding Dev named this address as the app's owner. */
export function isOwnerEmail(email: string): boolean {
  return ownerEmails().has(normalizeEmail(email));
}

/**
 * The role a new account gets.
 *
 * With "Continue with Google" on, every new account starts as `staff`: an
 * address someone merely typed proves nothing, so typing the builder's address
 * into the register form must never grant `owner`. Owner comes only from
 * `grantOwnerIfProven`, once the address is proven (a Google sign-in, a
 * verify-email link or a completed password reset).
 * With it off, the first account that can sign in owns the app and every later
 * one is staff (previously everyone got 'owner', so requireRole('owner')
 * guarded nothing).
 */
export async function roleForNewUser(): Promise<UserRole> {
  if (googleSignInEnabled()) return 'staff';
  return (await repo().countLoginUsers()) === 0 ? 'owner' : 'staff';
}

/**
 * THE one owner rule for Google sign-in apps (D9): an account becomes `owner`
 * when its address is PROVEN and Founding Dev names it as the builder's.
 * Anything else is returned unchanged. Never demotes.
 */
export async function grantOwnerIfProven(user: StoredUser): Promise<StoredUser> {
  if (!user.emailVerifiedAt || user.role === 'owner' || !isOwnerEmail(user.email)) return user;
  await repo().setRole(user.id, 'owner');
  return { ...user, role: 'owner' };
}

/**
 * The address of this account is now proven: stamp it, then apply the owner
 * rule. Every place that proves an address calls this, never
 * `markEmailVerified` alone, so the builder becomes owner however they prove it.
 */
export async function markAddressVerified(user: StoredUser, at = new Date()): Promise<StoredUser> {
  await repo().markEmailVerified(user.id, at);
  return grantOwnerIfProven({ ...user, emailVerifiedAt: user.emailVerifiedAt ?? at });
}

/** Drop the password hash — the wire type a client is allowed to see. */
function toAuthUser(user: StoredUser): AuthUser {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

function repo(): AuthRepository {
  return getAuthRepository();
}

/** Create a session row for a user. Shared with passwordReset.ts, which starts a fresh session after a reset. */
export async function issueSession(user: StoredUser): Promise<SessionResult> {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await repo().createSession({ token, userId: user.id, expiresAt });
  return { user: toAuthUser(user), token, expiresAt };
}

/**
 * Register a new account and start a session.
 *
 * The role comes from `roleForNewUser`: normally the FIRST user of an app is
 * the `owner` and every later self-registration is `staff`. Throws
 * `EmailTakenError` on a duplicate email.
 */
export async function register(input: Register): Promise<SessionResult> {
  const email = normalizeEmail(input.email);
  const existing = await repo().findUserByEmail(email);
  if (existing) throw new EmailTakenError();

  const passwordHash = await hashPassword(input.password);
  // Race-safe: two concurrent registers for the same email both pass the check
  // above, but the unique constraint makes exactly one createUser win; the
  // loser surfaces as EmailTakenError from the repository.
  const role = await roleForNewUser();
  const user = await repo().createUser({
    email,
    name: input.name ?? null,
    passwordHash,
    role,
  });
  // Opt-in gate: nobody signs in before confirming their address, so no session here either.
  if (requireVerifiedEmail()) {
    return {
      user: toAuthUser(user),
      token: '',
      expiresAt: new Date(0),
      verificationRequired: true,
    };
  }
  return issueSession(user);
}

/**
 * Verify credentials and start a session. Resolves `null` on any failure
 * (unknown email OR wrong password OR a passwordless user) — the caller must
 * not distinguish them, so the response can't be used to enumerate emails.
 * Throws `EmailNotVerifiedError` for a correct password on an unconfirmed address
 * when AUTH_REQUIRE_VERIFIED_EMAIL is on (off by default).
 */
export async function login(input: Login): Promise<SessionResult | null> {
  const email = normalizeEmail(input.email);
  const user = await repo().findUserByEmail(email);
  // Verify even when the user is missing? Not worth the timing-oracle defense
  // here: scrypt on a fixed dummy would double every failed-login's cost. We
  // accept the small timing signal; email enumeration is already possible via
  // register's 409.
  if (!user || !user.passwordHash) return null;
  const checkedHash = user.passwordHash;
  const ok = await verifyPassword(input.password, checkedHash);
  if (!ok) return null;
  // The check takes a moment (scrypt). If the password was removed or changed meanwhile
  // (a Google sign-in's D16 cleanup, a reset), that password no longer opens the account.
  const current = await repo().findUserById(user.id);
  if (!current || current.passwordHash !== checkedHash) return null;
  // Only AFTER the password checked out: an unconfirmed address is never revealed to a guesser.
  if (requireVerifiedEmail() && !user.emailVerifiedAt) throw new EmailNotVerifiedError();
  return issueSession(user);
}

/**
 * Resolve the user behind a session token, or `null` if the token is unknown
 * or expired. An expired session is deleted as a side effect (lazy sweep).
 */
export async function verifySession(token: string): Promise<AuthUser | null> {
  if (!token) return null;
  const found = await repo().findSessionWithUser(token);
  if (!found) return null;
  if (found.session.expiresAt.getTime() <= Date.now()) {
    await repo().deleteSession(token);
    return null;
  }
  return toAuthUser(found.user);
}

/** Revoke a session. Idempotent — logging out an unknown token is a no-op. */
export async function logout(token: string): Promise<void> {
  if (!token) return;
  await repo().deleteSession(token);
}
