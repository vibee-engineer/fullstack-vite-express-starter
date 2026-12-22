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
  brokerRefusalCode,
  GOOGLE_CALLBACK_PATH,
  GoogleSignInError,
  googleSignInErrorCode,
} from '@shared/googleSignIn';

import { env } from '../../env';
import { logger } from '../../logger';
import { EmailTakenError } from '../../repositories/authRepository';
import { createInvite } from './access';
import { signInWithGoogle } from './googleLink';
import type { SessionResult } from './index';

/** The cookie that carries `state.verifier` between the start and the callback. */
export const GOOGLE_FLOW_COOKIE = 'fdev_google_flow';
/** The broker keeps a pending flow 10 minutes; so does the cookie. */
export const GOOGLE_FLOW_TTL_MS = 10 * 60 * 1000;
const BROKER_TIMEOUT_MS = 10_000;

/** What the broker's POST /token answers with on 200. `sub` is per app, stable, opaque. */
const IdentitySchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  email_verified: z.boolean(),
  name: z.string().nullish(),
  picture: z.string().nullish(),
});

const b64url = (buf: Buffer) => buf.toString('base64url');

/** `<origin>/auth/google/callback`: the same URL at the start and at the redeem, or the broker refuses. */
const redirectUri = (origin: string) => `${origin}${GOOGLE_CALLBACK_PATH}`;

/** The broker's origin, no trailing slash. Only called while `googleSignInEnabled()`. */
function brokerOrigin(): string {
  return (env.FDEV_AUTH_URL ?? '').trim().replace(/\/+$/, '');
}

/**
 * Start a sign-in on `origin`, the host the person is on (`requestOrigin`, MD-0011).
 * `flow` goes in a short httpOnly, host-only cookie as `state.verifier.origin`, so
 * the callback redeems with the identical `redirect_uri`; `authorizeUrl` is where
 * the browser is redirected. A null origin (no usable host and no configured one)
 * is a failure, logged once.
 */
export function beginGoogleSignIn(origin: string | null): { authorizeUrl: string; flow: string } {
  if (!origin) {
    logger.error('Google sign-in: no usable request host and no APP_URL / ALLOWED_ORIGIN');
    throw new GoogleSignInError('sign_in_failed');
  }
  const state = b64url(randomBytes(32));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const url = new URL(`${brokerOrigin()}/api/app-auth/google/authorize`);
  url.search = new URLSearchParams({
    app_id: (env.FDEV_AUTH_APP_ID ?? '').trim(),
    redirect_uri: redirectUri(origin),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return {
    authorizeUrl: url.toString(),
    flow: `${state}.${verifier}.${b64url(Buffer.from(origin))}`,
  };
}

/** The origin the flow started on, from the cookie; null unless it is a bare http(s) origin. */
function originFromFlow(encoded: string | undefined): string | null {
  if (!encoded) return null;
  try {
    const url = new URL(Buffer.from(encoded, 'base64url').toString());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** Constant-time string equality (length is not hidden). */
export function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** This app's credentials at the broker. Only ever sent in a request body, never in a URL or a log. */
function appCredentials() {
  return {
    app_id: (env.FDEV_AUTH_APP_ID ?? '').trim(),
    app_secret: (env.FDEV_AUTH_APP_SECRET ?? '').trim(),
  };
}

/**
 * POST to a broker path and read the identity it vouches for. The one place that
 * talks to the broker server to server: a timeout, every failure mapped to a
 * `GoogleSignInError`, and only the broker's own error code ever logged.
 * `what` names the call in the log line.
 */
async function brokerIdentity(path: string, body: Record<string, string>, what: string) {
  let res: Response;
  try {
    res = await fetch(`${brokerOrigin()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(BROKER_TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn({ err: (err as Error).name }, 'Google sign-in: broker unreachable');
    throw new GoogleSignInError('sign_in_failed');
  }
  if (!res.ok) {
    // 400/401/403 { error }: a reused or expired code, a wrong secret, a published app, a blocked app.
    // Log the broker's code, never the request.
    const refusal = (await res.json().catch(() => null)) as { error?: unknown } | null;
    logger.warn(
      { status: res.status, error: refusal?.error },
      `Google sign-in: broker refused ${what}`,
    );
    // Only an allowed code is carried on; a person is told apart only for a blocked app,
    // every other refusal stays the generic 'sign_in_failed' (D1).
    const brokerCode = brokerRefusalCode(refusal?.error);
    throw new GoogleSignInError(
      brokerCode === 'app_blocked' ? 'app_blocked' : 'sign_in_failed',
      brokerCode,
    );
  }
  const parsed = IdentitySchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) {
    logger.warn('Google sign-in: broker answered 200 with an unreadable identity');
    throw new GoogleSignInError('sign_in_failed');
  }
  return parsed.data;
}

/** Spend the code at the broker. Throws `GoogleSignInError` for every way it can fail. */
function redeemCode(code: string, verifier: string, origin: string) {
  return brokerIdentity(
    '/api/app-auth/token',
    { ...appCredentials(), code, code_verifier: verifier, redirect_uri: redirectUri(origin) },
    'the code',
  );
}

/** Hand a vouched identity to googleLink (the user, the link, roles) and start the session. */
async function startSession(identity: Awaited<ReturnType<typeof brokerIdentity>>) {
  try {
    return await signInWithGoogle(identity);
  } catch (err) {
    if (err instanceof GoogleSignInError) throw err;
    // The name only: a database error's message can echo the person's email, and we never log emails.
    logger.error(
      { err: (err as Error).name },
      'Google sign-in: linking the identity to a user failed',
    );
    throw new GoogleSignInError('sign_in_failed');
  }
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
  const [expectedState, verifier, encodedOrigin] = (flow ?? '').split('.');
  const state = typeof query.state === 'string' ? query.state : '';
  const origin = originFromFlow(encodedOrigin);
  // No cookie, or a state that is not ours: a forged or stale callback. Say nothing else about it.
  if (!expectedState || !verifier || !origin || !state || !sameString(state, expectedState)) {
    throw new GoogleSignInError('sign_in_failed');
  }
  // The broker's refusals arrive as ?error=<code>&state=<ours>; show the ones we have a message for.
  if (typeof query.error === 'string') {
    throw new GoogleSignInError(googleSignInErrorCode(query.error));
  }
  if (typeof query.code !== 'string' || !query.code) {
    throw new GoogleSignInError('sign_in_failed');
  }

  return startSession(await redeemCode(query.code, verifier, origin));
}

/**
 * Make sure the preview test person has a user row, so an invite-only app lets them
 * in (D20, lead-b-D-0005). This is the ONLY place that invites on someone's behalf:
 * mayCreateAccount and every other path are unchanged, so a real stranger is still
 * refused. A row that is already there (EmailTakenError) is fine.
 */
async function ensureTestPersonRow(email: string): Promise<void> {
  try {
    await createInvite(email);
  } catch (err) {
    if (err instanceof EmailTakenError) return;
    // The name only: a database error's message can echo the email, and we never log emails.
    logger.error(
      { err: (err as Error).name },
      'Google sign-in: could not add the preview test person',
    );
    throw new GoogleSignInError('sign_in_failed');
  }
}

/**
 * Preview only (MD-0023, MD-0024): ask the broker for its fake test person and sign
 * them in, so the agent can check a Google-only app without a Google click. The
 * broker refuses it (403 preview_only) once the app is published. On an
 * invite-only app the person is first given a row (ensureTestPersonRow). The caller
 * (routes/googleSso.ts) decides WHO may ask; this only does it.
 */
export async function signInAsPreviewTest(): Promise<SessionResult> {
  const identity = await brokerIdentity(
    '/api/app-auth/preview-test-sign-in',
    appCredentials(),
    'the preview test sign-in',
  );
  await ensureTestPersonRow(identity.email);
  return startSession(identity);
}
