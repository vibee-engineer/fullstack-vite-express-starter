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
 *
 * Insert first, then check: a check-then-insert lets concurrent requests all
 * pass the check (measured: 8 at once sent 3 emails). Here every request
 * inserts its own row, then reads the window; only the OLDEST row in the
 * cooldown window may send, and any other request deletes its own row and
 * answers null. A throttled request therefore leaves nothing behind: it cannot
 * extend the cooldown, use up the hourly cap, or replace the real owner's link.
 * (Rows are ordered by creation time, ties by hash, the same on all three repos.)
 */
export function issueAuthToken(userId: string, purpose: AuthTokenPurpose): Promise<string | null> {
  return serialized(`${userId}:${purpose}`, () => issueOnce(userId, purpose));
}

/**
 * One at a time per address inside this process. Insert-then-check alone still
 * lets two requests whose inserts overlap both read themselves as oldest
 * (measured on Postgres 17: 2 of 8 sent), so the in-process queue makes the
 * single-process case exact. Requests for one address served by DIFFERENT processes
 * (two machines, or concurrent Vercel instances) can still both win, within the
 * insert latency plus the clock skew between hosts; then two emails go out, but
 * the winner only invalidates older links, so at least one link always works.
 * The hourly cap bounds the overshoot. Memory is one promise per address in flight.
 */
const queues = new Map<string, Promise<unknown>>();
function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

/** Strictly increasing creation stamps: two requests in one millisecond still have an order. */
let lastStamp = 0;
function nextStamp(): Date {
  const wall = Date.now();
  if (lastStamp - wall > 1000) lastStamp = wall; // the clock moved back: follow it
  lastStamp = Math.max(wall, lastStamp + 1);
  return new Date(lastStamp);
}

async function issueOnce(userId: string, purpose: AuthTokenPurpose): Promise<string | null> {
  const repo = getAuthRepository();
  const now = new Date();
  const token = newSessionToken();
  const tokenHash = hashToken(token);
  const stamp = nextStamp();
  await repo.createAuthToken({
    tokenHash,
    userId,
    purpose,
    expiresAt: new Date(now.getTime() + TOKEN_TTL_MS[purpose]),
    createdAt: stamp,
  });
  const cooldownStart = now.getTime() - COOLDOWN_MS;
  const recent = await repo.listAuthTokensSince(userId, purpose, new Date(now.getTime() - HOUR_MS));
  const inCooldown = recent.filter((r) => r.createdAt.getTime() >= cooldownStart);
  const oldestInCooldown = inCooldown[0]?.tokenHash === tokenHash;
  // The hourly cap counts this row and the rows OLDER than it, never concurrent newer ones
  // (those are about to delete themselves), so a burst cannot trip the cap on the winner.
  const rank = recent.findIndex((r) => r.tokenHash === tokenHash) + 1;
  if (!oldestInCooldown || rank > MAX_PER_HOUR) {
    await repo.deleteAuthToken(tokenHash);
    return null;
  }
  // Replace only OLDER links. Two processes can both win (see serialized()); each must leave
  // the other's newer link alive, or both links die.
  await repo.invalidateAuthTokens(userId, purpose, now, tokenHash, stamp);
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
