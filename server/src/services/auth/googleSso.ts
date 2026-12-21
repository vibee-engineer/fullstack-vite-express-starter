/**
 * googleSso.ts — the HTTP side of "Continue with Google" through Founding Dev's
 * sign-in broker (contract MD-0002). Nothing here knows about Google itself:
 * the broker does the Google exchange and vouches for who the person is.
 *
 *   begin:   state + PKCE verifier  →  the broker's authorize URL
 *   finish:  check state, POST /api/app-auth/token, hand the identity to
 *            googleLink.signInWithGoogle, which owns the user, the (provider,
 *            sub) link, the D16 rule and roles. This file never repeats them.
 *
 * Cookie writes stay in the route (routes/googleSso.ts); this file is Express-free.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import {
  GOOGLE_CALLBACK_PATH,
  googleSignInErrorCode,
  type GoogleSignInErrorCode,
} from '@shared/googleSignIn';

import { env } from '../../env';
import { logger } from '../../logger';
import { publicBaseUrl } from './appUrl';
import { signInWithGoogle } from './googleLink';
import type { SessionResult } from './index';

/** The cookie that carries `state.verifier` between the start and the callback. */
export const GOOGLE_FLOW_COOKIE = 'fdev_google_flow';
/** The broker keeps a pending flow 10 minutes; so does the cookie. */
export const GOOGLE_FLOW_TTL_MS = 10 * 60 * 1000;
const BROKER_TIMEOUT_MS = 10_000;

/** A failure with a code the sign-in page can show (see shared/googleSignIn.ts). */
export class GoogleSignInError extends Error {
  constructor(public readonly code: GoogleSignInErrorCode) {
    super(code);
    this.name = 'GoogleSignInError';
  }
}

/** What the broker's POST /token answers with on 200. `sub` is per app, stable, opaque. */
const IdentitySchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  email_verified: z.boolean(),
  name: z.string().nullish(),
  picture: z.string().nullish(),
});

const b64url = (buf: Buffer) => buf.toString('base64url');

/** `<app origin>/auth/google/callback`, from the configured origin and never the request's Host. */
function redirectUri(): string {
  const base = publicBaseUrl();
  if (!base) {
    logger.error('Google sign-in: no trusted APP_URL / ALLOWED_ORIGIN to build the callback from');
    throw new GoogleSignInError('sign_in_failed');
  }
  return `${base}${GOOGLE_CALLBACK_PATH}`;
}

/** The broker's origin, no trailing slash. Only called while `googleSignInEnabled()`. */
function brokerOrigin(): string {
  return (env.FDEV_AUTH_URL ?? '').trim().replace(/\/+$/, '');
}

/**
 * Start a sign-in. `flow` goes in a short httpOnly cookie as `state.verifier`;
 * `authorizeUrl` is where the browser is redirected.
 */
export function beginGoogleSignIn(): { authorizeUrl: string; flow: string } {
  const state = b64url(randomBytes(32));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const url = new URL(`${brokerOrigin()}/api/app-auth/google/authorize`);
  url.search = new URLSearchParams({
    app_id: (env.FDEV_AUTH_APP_ID ?? '').trim(),
    redirect_uri: redirectUri(),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return { authorizeUrl: url.toString(), flow: `${state}.${verifier}` };
}

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Spend the code at the broker. Throws `GoogleSignInError` for every way it can fail. */
async function redeemCode(code: string, verifier: string) {
  let res: Response;
  try {
    res = await fetch(`${brokerOrigin()}/api/app-auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        app_id: (env.FDEV_AUTH_APP_ID ?? '').trim(),
        app_secret: (env.FDEV_AUTH_APP_SECRET ?? '').trim(),
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri(),
      }),
      signal: AbortSignal.timeout(BROKER_TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn({ err: (err as Error).name }, 'Google sign-in: broker unreachable');
    throw new GoogleSignInError('sign_in_failed');
  }
  if (!res.ok) {
    // 400/401 { error }: a reused or expired code, a wrong secret. Log the broker's code, never the request.
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    logger.warn(
      { status: res.status, error: body?.error },
      'Google sign-in: broker refused the code',
    );
    throw new GoogleSignInError('sign_in_failed');
  }
  const parsed = IdentitySchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) {
    logger.warn('Google sign-in: broker answered 200 with an unreadable identity');
    throw new GoogleSignInError('sign_in_failed');
  }
  return parsed.data;
}

/**
 * Finish a sign-in from the callback's query and the flow cookie. Resolves the
 * same `SessionResult` as login, so the route sets the cookie with
 * `setSessionCookie`. Throws `GoogleSignInError`; the route turns it into a
 * redirect to the sign-in page.
 */
export async function finishGoogleSignIn(
  query: { code?: unknown; state?: unknown; error?: unknown },
  flow: string | null,
): Promise<SessionResult> {
  const [expectedState, verifier] = (flow ?? '').split('.');
  const state = typeof query.state === 'string' ? query.state : '';
  // No cookie, or a state that is not ours: a forged or stale callback. Say nothing else about it.
  if (!expectedState || !verifier || !state || !sameString(state, expectedState)) {
    throw new GoogleSignInError('sign_in_failed');
  }
  // The broker's refusals arrive as ?error=<code>&state=<ours>; show the ones we have a message for.
  if (typeof query.error === 'string') {
    throw new GoogleSignInError(googleSignInErrorCode(query.error));
  }
  if (typeof query.code !== 'string' || !query.code) {
    throw new GoogleSignInError('sign_in_failed');
  }

  const identity = await redeemCode(query.code, verifier);
  try {
    return await signInWithGoogle(identity);
  } catch (err) {
    if (err instanceof GoogleSignInError) throw err;
    logger.error({ err }, 'Google sign-in: linking the identity to a user failed');
    throw new GoogleSignInError('sign_in_failed');
  }
}
