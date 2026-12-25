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

import type { AuthUser, Login, Register } from '@shared/types';
import { requireVerifiedEmail, signInOn } from '../../env';
import { logger } from '../../logger';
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

/** Thrown when someone tries to sign in or up in an app that has no sign-in. */
export class SignInOffError extends Error {
  readonly status = 403;
  readonly code = 'SIGN_IN_OFF';
  constructor() {
    super('Sign-in is not turned on for this app.');
    this.name = 'SignInOffError';
  }
}

/**
 * May a session start in this app? Call it FIRST in anything that would start
 * one, so a refusal writes nothing, mails nothing and tells nothing apart.
 */
export function assertSignInOn(): void {
  if (signInOn()) return;
  logger.warn("sign-in refused: AUTH_MODE is 'none' in shared/src/config/access.ts");
  throw new SignInOffError();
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

/** Drop the password hash — the wire type a client is allowed to see. */
function toAuthUser(user: StoredUser): AuthUser {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

function repo(): AuthRepository {
  return getAuthRepository();
}

/** Create a session row for a user. Shared with passwordReset.ts, which starts a fresh session after a reset. */
export async function issueSession(user: StoredUser): Promise<SessionResult> {
  assertSignInOn();
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await repo().createSession({ token, userId: user.id, expiresAt });
  return { user: toAuthUser(user), token, expiresAt };
}

/**
 * Register a new account and start a session.
 *
 * The FIRST user of an app is the `owner`; every later self-registration is
 * `staff`. (An app that wants invite-only staff simply doesn't expose the
 * register route — the columns stay unused.) Throws `EmailTakenError` on a
 * duplicate email.
 */
export async function register(input: Register): Promise<SessionResult> {
  // Before any write: with AUTH_REQUIRE_VERIFIED_EMAIL on, this path never reaches issueSession.
  assertSignInOn();
  const email = normalizeEmail(input.email);
  const existing = await repo().findUserByEmail(email);
  if (existing) throw new EmailTakenError();

  const passwordHash = await hashPassword(input.password);
  // Race-safe: two concurrent registers for the same email both pass the check
  // above, but the unique constraint makes exactly one createUser win; the
  // loser surfaces as EmailTakenError from the repository.
  // First account that can sign in owns the app; every later self-sign-up is
  // staff (previously everyone got 'owner', so requireRole('owner') guarded nothing).
  const role = (await repo().countLoginUsers()) === 0 ? 'owner' : 'staff';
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
  // Before the password check: a right and a wrong password must answer the same.
  assertSignInOn();
  const email = normalizeEmail(input.email);
  const user = await repo().findUserByEmail(email);
  // Verify even when the user is missing? Not worth the timing-oracle defense
  // here: scrypt on a fixed dummy would double every failed-login's cost. We
  // accept the small timing signal; email enumeration is already possible via
  // register's 409.
  if (!user || !user.passwordHash) return null;
  const ok = await verifyPassword(input.password, user.passwordHash);
  if (!ok) return null;
  // Only AFTER the password checked out: an unconfirmed address is never revealed to a guesser.
  if (requireVerifiedEmail() && !user.emailVerifiedAt) throw new EmailNotVerifiedError();
  return issueSession(user);
}

/**
 * Resolve the user behind a session token, or `null` if the token is unknown
 * or expired. An expired session is deleted as a side effect (lazy sweep).
 *
 * In an app with no sign-in no token is anybody, also one from an earlier time.
 * The database is still asked first, so a dead database stays an error (health
 * checks rely on that) and never looks like "signed out".
 */
export async function verifySession(token: string): Promise<AuthUser | null> {
  if (!token) return null;
  const found = await repo().findSessionWithUser(token);
  if (!found) return null;
  if (found.session.expiresAt.getTime() <= Date.now()) {
    await repo().deleteSession(token);
    return null;
  }
  return signInOn() ? toAuthUser(found.user) : null;
}

/** Revoke a session. Idempotent — logging out an unknown token is a no-op. */
export async function logout(token: string): Promise<void> {
  if (!token) return;
  await repo().deleteSession(token);
}
