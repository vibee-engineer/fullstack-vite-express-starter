/**
 * passwordReset.ts — "forgot my password": mail a single-use link, then set a
 * new password with it.
 *
 * Rules this file keeps (each has a test):
 *   - No account enumeration: `requestPasswordReset` returns nothing and the
 *     route answers the same 202 for a known and an unknown address. (Awaiting
 *     the send makes a known address slower; `login` already documents
 *     accepting that timing signal, and register answers 409, so we accept it.)
 *   - The token is random, stored only as a sha256, single use, valid 60 min.
 *   - A new request replaces the old token; per-address cooldown in tokens.ts.
 *   - The link base is APP_URL / ALLOWED_ORIGIN (appUrl.ts), never the Host
 *     header. In production a localhost base means "not configured": log, send
 *     nothing, still answer 202.
 *   - The token travels in the link's #fragment (see client ResetPasswordPage),
 *     so nothing is spent on GET and mail scanners that prefetch links are harmless.
 *   - A reset signs the account out everywhere, kills every other reset token,
 *     and starts a fresh session. Completing it also proves the mailbox, so the
 *     address counts as verified.
 *   - A completed reset mails "your password was changed" to the address (no link).
 *   - A passwordless user (an invited profile) can reset: that sets their FIRST
 *     password. It needs control of the mailbox, which is the invite's trust.
 */

import type { ResetPassword } from '@shared/types';

import { env } from '../../env';
import { logger } from '../../logger';
import { getAuthRepository } from '../../repositories/authRepository';
import { sendEmailBounded } from '../email';
import { passwordChangedEmail, passwordResetEmail } from '../email/templates';
import { assertSignInOn, issueSession, normalizeEmail, type SessionResult } from './index';
import { publicBaseUrl } from './appUrl';
import { hashPassword } from './password';
import { consumeAuthToken, issueAuthToken, TOKEN_TTL_MS } from './tokens';

/** Path of the page that reads the token from the #fragment. */
export const RESET_PAGE_PATH = '/reset-password';

/**
 * Mail a reset link to `email` if an account has it. Never reveals whether it
 * did. Throws only `SignInOffError`, before the address is looked at.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  assertSignInOn();
  try {
    const user = await getAuthRepository().findUserByEmail(normalizeEmail(email));
    if (!user) return;
    const base = publicBaseUrl();
    if (!base) {
      logger.error(
        "password reset not sent: APP_URL is not set to the app's public address (it is empty or points at localhost)",
      );
      return;
    }
    const token = await issueAuthToken(user.id, 'password_reset');
    if (!token) return; // asked too recently: same answer, nothing sent
    const mail = passwordResetEmail({
      appName: env.APP_NAME,
      link: `${base}${RESET_PAGE_PATH}#token=${encodeURIComponent(token)}`,
      minutes: TOKEN_TTL_MS.password_reset / 60000,
    });
    await sendEmailBounded({ to: user.email, ...mail });
  } catch (err) {
    // A broken database or provider must not turn into a different answer.
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      'password reset request failed',
    );
  }
}

/** Spend the token and set the password. `null` when the link is unknown, used or expired. */
export async function resetPassword(input: ResetPassword): Promise<SessionResult | null> {
  // Before the one-time link is spent: a refused reset leaves link and password as they were.
  assertSignInOn();
  const userId = await consumeAuthToken(input.token, 'password_reset');
  if (!userId) return null;
  const repo = getAuthRepository();
  const user = await repo.findUserById(userId);
  if (!user) return null;
  const now = new Date();
  await repo.setPasswordHash(user.id, await hashPassword(input.password));
  await repo.markEmailVerified(user.id, now);
  await repo.deleteSessionsForUser(user.id);
  await repo.invalidateAuthTokens(user.id, 'password_reset', now);
  const fresh = (await repo.findUserById(user.id)) ?? user;
  const session = await issueSession(fresh);
  // Tell the mailbox owner. sendEmailBounded never throws: a failed send never undoes the reset.
  await sendEmailBounded({ to: user.email, ...passwordChangedEmail({ appName: env.APP_NAME }) });
  return session;
}
