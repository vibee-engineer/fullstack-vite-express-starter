/**
 * emailVerification.ts — confirm an address by mailing a link. DORMANT: nothing
 * here runs unless AUTH_REQUIRE_VERIFIED_EMAIL is on.
 *
 * Off (the default): register sends no email, login is never gated, and the
 * /verify-email and /resend-verification routes still work but nobody needs them.
 * On: register mails the link and answers without a session, login answers 403
 * EMAIL_NOT_VERIFIED until the link is used, and `resendVerification` lets a
 * person whose link expired ask again.
 *
 * Why gated: most apps made here are owner-plus-staff tools, and on a preview
 * the log driver cannot reach anyone, so gating by default would lock people
 * out of their own app. Turn it on only after email really sends.
 */

import { env } from '../../env';
import { logger } from '../../logger';
import { getAuthRepository } from '../../repositories/authRepository';
import { sendEmailBounded } from '../email';
import { verifyEmail } from '../email/templates';
import { markAddressVerified, normalizeEmail } from './index';
import { publicBaseUrl } from './appUrl';
import { consumeAuthToken, issueAuthToken, TOKEN_TTL_MS } from './tokens';

/** Path of the page that reads the token from the #fragment. */
export const VERIFY_PAGE_PATH = '/verify-email';

/**
 * Mail a verification link to `email` when the account exists and is not yet
 * verified. Called by the register route (only when the gate is on) and by the
 * resend route. Never throws, never reveals whether an account exists.
 */
export async function sendVerification(email: string): Promise<void> {
  try {
    const user = await getAuthRepository().findUserByEmail(normalizeEmail(email));
    if (!user || user.emailVerifiedAt) return;
    const base = publicBaseUrl();
    if (!base) {
      logger.error("verification email not sent: APP_URL is not set to the app's public address");
      return;
    }
    const token = await issueAuthToken(user.id, 'email_verify');
    if (!token) return;
    const mail = verifyEmail({
      appName: env.APP_NAME,
      link: `${base}${VERIFY_PAGE_PATH}#token=${encodeURIComponent(token)}`,
      hours: TOKEN_TTL_MS.email_verify / 3600000,
    });
    await sendEmailBounded({ to: user.email, ...mail });
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      'verification email failed',
    );
  }
}

/** Spend the link and stamp the address verified. `false` when the link is unknown, used or expired. */
export async function verifyEmailToken(token: string): Promise<boolean> {
  const userId = await consumeAuthToken(token, 'email_verify');
  if (!userId) return false;
  const user = await getAuthRepository().findUserById(userId);
  if (user) await markAddressVerified(user);
  return true;
}
