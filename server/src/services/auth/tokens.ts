/**
 * tokens.ts — single-use emailed tokens (password reset, email verification).
 *
 * One owner for the mechanics both flows share: mint a random token, store only
 * its sha256, spend it exactly once, and throttle how often one address can
 * request one. The flows themselves live in passwordReset.ts and
 * emailVerification.ts.
 *
 * Throttle (per address, in addition to the per-IP `emailSendLimiter`): one
 * token per 60 s and at most 5 per hour. Over the limit the request still gets
 * the same 202 and nothing is sent, so an attacker can neither mail-bomb a
 * victim nor tell from the answer that a limit was hit.
 */

import { getAuthRepository, type AuthTokenPurpose } from '../../repositories/authRepository';
import { hashToken, newSessionToken } from './password';

export const TOKEN_TTL_MS: Record<AuthTokenPurpose, number> = {
  password_reset: 60 * 60 * 1000, // 60 minutes
  email_verify: 24 * 60 * 60 * 1000, // 24 hours
};

export const COOLDOWN_MS = 60 * 1000;
export const MAX_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Mint a token for a user, replacing any unused one. Returns the raw token (to
 * put in the email) or `null` when this address asked too recently.
 */
export async function issueAuthToken(
  userId: string,
  purpose: AuthTokenPurpose,
): Promise<string | null> {
  const repo = getAuthRepository();
  const now = new Date();
  if (
    (await repo.countAuthTokensSince(userId, purpose, new Date(now.getTime() - COOLDOWN_MS))) > 0
  ) {
    return null;
  }
  if (
    (await repo.countAuthTokensSince(userId, purpose, new Date(now.getTime() - HOUR_MS))) >=
    MAX_PER_HOUR
  ) {
    return null;
  }
  await repo.invalidateAuthTokens(userId, purpose, now);
  const token = newSessionToken();
  await repo.createAuthToken({
    tokenHash: hashToken(token),
    userId,
    purpose,
    expiresAt: new Date(now.getTime() + TOKEN_TTL_MS[purpose]),
  });
  // Postgres has no TTL index: sweep what expired a day ago, on the way past.
  await repo.deleteExpiredAuthTokens(new Date(now.getTime() - 24 * HOUR_MS));
  return token;
}

/** Spend a raw token once. The user id, or `null` (unknown, used, expired, or another purpose). */
export async function consumeAuthToken(
  token: string,
  purpose: AuthTokenPurpose,
): Promise<string | null> {
  if (!token) return null;
  const found = await getAuthRepository().consumeAuthToken(hashToken(token), purpose, new Date());
  return found ? found.userId : null;
}
