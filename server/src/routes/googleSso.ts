/**
 * googleSso.ts (routes) — the two browser-facing steps of "Continue with Google".
 *
 *   GET /auth/google/start     → 302 to the broker (sets the flow cookie)
 *   GET /auth/google/callback  → 302 to `/` signed in, or to /login?google_error=<code>
 *
 * Mounted at /auth/google in app.ts, NOT under /api: the broker sends the
 * browser to `<app origin>/auth/google/callback`. nginx.conf and Vite forward
 * that prefix here. Off (404) until all three FDEV_AUTH_* values are set.
 */

import { Router, type Response } from 'express';

import {
  GOOGLE_AUTH_BASE_PATH,
  GoogleSignInError,
  googleSignInFailurePath,
  type GoogleSignInErrorCode,
} from '@shared/googleSignIn';

import { googleSignInEnabled, PREVIEW_TEST_HEADER, previewTestToken } from '../env';
import { asyncHandler } from '../middleware/async-handler';
import { isHttpsRequest, readCookie, setSessionCookie } from '../middleware/auth';
import { requestOrigin } from '../services/auth/appUrl';
import {
  beginGoogleSignIn,
  finishGoogleSignIn,
  GOOGLE_FLOW_COOKIE,
  GOOGLE_FLOW_TTL_MS,
  sameString,
  signInAsPreviewTest,
} from '../services/auth/googleSso';

export const googleSsoRouter = Router();

// Lax: both ends are top-level GET navigations, which Lax cookies ride on.
// Path-scoped so the flow cookie never travels with an ordinary request, and
// host-only (never a Domain attribute): it must come back on the host it was set on.
function flowCookieOptions(res: Response) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isHttpsRequest(res),
    path: GOOGLE_AUTH_BASE_PATH,
  };
}

function fail(res: Response, code: GoogleSignInErrorCode) {
  res.redirect(302, googleSignInFailurePath(code));
}

googleSsoRouter.use((_req, res, next) => {
  if (!googleSignInEnabled()) {
    return next({ status: 404, message: 'Not found', code: 'NOT_FOUND' });
  }
  // The callback URL carries a one-time code: keep it out of every cache.
  res.setHeader('Cache-Control', 'no-store');
  next();
});

googleSsoRouter.get('/start', (req, res) => {
  let begun;
  try {
    begun = beginGoogleSignIn(requestOrigin(req));
  } catch (err) {
    if (err instanceof GoogleSignInError) return fail(res, err.code);
    throw err;
  }
  res.cookie(GOOGLE_FLOW_COOKIE, begun.flow, {
    ...flowCookieOptions(res),
    maxAge: GOOGLE_FLOW_TTL_MS,
  });
  res.redirect(302, begun.authorizeUrl);
});

googleSsoRouter.get(
  '/callback',
  asyncHandler(async (req, res) => {
    const flow = readCookie(req.headers.cookie, GOOGLE_FLOW_COOKIE);
    // One use only: gone whether this attempt works or not.
    res.clearCookie(GOOGLE_FLOW_COOKIE, flowCookieOptions(res));
    try {
      const session = await finishGoogleSignIn(req.query, flow);
      setSessionCookie(res, session.token);
      res.redirect(302, '/');
    } catch (err) {
      if (err instanceof GoogleSignInError) return fail(res, err.code);
      throw err;
    }
  }),
);

/**
 * POST /auth/google/preview-test — PREVIEW ONLY (MD-0023, MD-0024). The agent's
 * sign_in_to_preview calls it server side to sign in as the broker's fake test
 * person, so a Google-only app can be checked without a Google click.
 *
 * The guard is a secret, not the network: the route answers only a request whose
 * `X-Fdev-Preview-Test` header equals FDEV_PREVIEW_TEST_TOKEN (compared in constant
 * time), a variable the platform puts in the PREVIEW env and nowhere else. Loopback
 * or X-Forwarded-* checks would prove nothing, since nginx and Vite make outside
 * requests look local. With no token, or a missing or wrong header, it is a plain
 * 404, so a published app (no token) has no such route and a guesser learns nothing.
 *
 * 200 { user } + the session cookie on success (like /api/auth/login); 502
 * { error: { code, message } } when the broker refuses or is unreachable. `code` is the
 * broker's own refusal when it is one of BROKER_REFUSAL_CODES (preview_only once the
 * app is published, invalid_client, sign_in_disabled, app_blocked,
 * temporarily_unavailable), so the agent can say why; anything else, and an
 * unreachable broker, is 'sign_in_failed'. On an invite-only app the
 * test person is first given a row (D20, lead-b-D-0005), so that is not a refusal.
 */
googleSsoRouter.post(
  '/preview-test',
  asyncHandler(async (req, res, next) => {
    const token = previewTestToken();
    const presented = req.get(PREVIEW_TEST_HEADER);
    if (!token || !presented || !sameString(presented, token)) {
      return next({ status: 404, message: 'Not found', code: 'NOT_FOUND' });
    }
    try {
      const session = await signInAsPreviewTest();
      setSessionCookie(res, session.token);
      res.json({ user: session.user });
    } catch (err) {
      if (err instanceof GoogleSignInError) {
        return next({
          status: 502,
          message: 'The preview test sign-in did not work.',
          // the broker's own refusal when it is one we pass on (MD-0027), else the generic one
          code: err.brokerCode ?? 'sign_in_failed',
        });
      }
      throw err;
    }
  }),
);
