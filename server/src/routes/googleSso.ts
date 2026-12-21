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

import { googleSignInEnabled } from '../env';
import { asyncHandler } from '../middleware/async-handler';
import { isHttpsRequest, readCookie, setSessionCookie } from '../middleware/auth';
import { requestOrigin } from '../services/auth/appUrl';
import {
  beginGoogleSignIn,
  finishGoogleSignIn,
  GOOGLE_FLOW_COOKIE,
  GOOGLE_FLOW_TTL_MS,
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
