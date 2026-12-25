/**
 * auth.ts — register / login / logout / me / forgot-password / reset-password.
 *
 * Same four rules as tasks.ts (validate → asyncHandler → repository/service →
 * `next({status,...})` errors). The one addition is the session cookie: writes
 * happen only here and in middleware/auth.ts, never in the service.
 *
 * Opt-in: mounted in routes/index.ts, but an app that doesn't need login simply
 * doesn't call these endpoints — the User/Session tables sit unused.
 */

import { Router } from 'express';
import { GOOGLE_SIGN_IN_ERRORS } from '@shared/googleSignIn';
import {
  EmailOnlySchema,
  SetSignInAccessSchema,
  LoginSchema,
  RegisterSchema,
  ResetPasswordSchema,
  VerifyEmailSchema,
} from '@shared/schemas/auth';
import type {
  EmailOnly,
  Login,
  Register,
  ResetPassword,
  SetSignInAccess,
  VerifyEmail,
} from '@shared/types';

import { googleSignInEnabled } from '../env';
import { asyncHandler } from '../middleware/async-handler';
import {
  authRequired,
  clearSessionCookie,
  readSessionCookie,
  requireRole,
  setSessionCookie,
} from '../middleware/auth';
import { authLimiter, emailSendLimiter } from '../middleware/rate-limit';
import { validate } from '../middleware/validate';
import { EmailNotVerifiedError, EmailTakenError, login, logout, register } from '../services/auth';
import {
  createInvite,
  mayCreateAccount,
  setSignInAccess,
  signInAccess,
} from '../services/auth/access';
import { sendVerification, verifyEmailToken } from '../services/auth/emailVerification';
import { requestPasswordReset, resetPassword } from '../services/auth/passwordReset';

export const authRouter = Router();

/** POST /api/auth/register → 201 { user } + session cookie | 403 INVITE_REQUIRED (invite-only, Google on) */
authRouter.post(
  '/register',
  authLimiter,
  validate(RegisterSchema),
  asyncHandler(async (req, res, next) => {
    // Invite-only (D15): a password form must not be a way around it. Invited people
    // sign in with Google, or set a first password by reset email.
    if (!(await mayCreateAccount((req.body as Register).email, { proven: false }))) {
      return next({
        status: 403,
        message: GOOGLE_SIGN_IN_ERRORS.invite_required,
        code: 'INVITE_REQUIRED',
      });
    }
    try {
      const result = await register(req.body as Register);
      if (result.verificationRequired) {
        // AUTH_REQUIRE_VERIFIED_EMAIL is on: mail the link, start no session.
        await sendVerification((req.body as Register).email);
        res.status(201).json({ user: result.user, verificationRequired: true });
        return;
      }
      setSessionCookie(res, result.token);
      res.status(201).json({ user: result.user });
    } catch (err) {
      if (err instanceof EmailTakenError) {
        return next({
          status: 409,
          message: 'An account with that email already exists.',
          code: 'EMAIL_TAKEN',
        });
      }
      throw err;
    }
  }),
);

/** POST /api/auth/login → 200 { user } + session cookie | 401 */
authRouter.post(
  '/login',
  authLimiter,
  validate(LoginSchema),
  asyncHandler(async (req, res, next) => {
    let result;
    try {
      result = await login(req.body as Login);
    } catch (err) {
      if (err instanceof EmailNotVerifiedError) {
        return next({
          status: 403,
          message: 'Confirm your email first. Check your inbox for the link.',
          code: 'EMAIL_NOT_VERIFIED',
        });
      }
      throw err;
    }
    if (!result) {
      return next({
        status: 401,
        message: 'Incorrect email or password.',
        code: 'INVALID_CREDENTIALS',
      });
    }
    setSessionCookie(res, result.token);
    res.json({ user: result.user });
  }),
);

/** POST /api/auth/logout → 204. Idempotent — always clears the cookie. */
authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    const token = readSessionCookie(req.headers.cookie);
    if (token) await logout(token);
    clearSessionCookie(res);
    res.status(204).end();
  }),
);

/** GET /api/auth/providers → 200 { google }. Tells the sign-in page whether to show "Continue with Google". Public. */
authRouter.get('/providers', (_req, res) => {
  res.json({ google: googleSignInEnabled() });
});

/** GET /api/auth/me → 200 { user } | 401. The client's "am I logged in?" probe. */
authRouter.get(
  '/me',
  authRequired,
  asyncHandler(async (req, res) => {
    res.json({ user: req.user });
  }),
);

/**
 * POST /api/auth/forgot-password { email } → ALWAYS 202 { ok: true }.
 *
 * The same answer whether or not the address has an account (no enumeration),
 * and whether or not the per-address cooldown stopped the send. `emailSendLimiter`
 * counts every request per IP; authLimiter would never fire here.
 */
authRouter.post(
  '/forgot-password',
  emailSendLimiter,
  validate(EmailOnlySchema),
  asyncHandler(async (req, res) => {
    await requestPasswordReset((req.body as EmailOnly).email);
    res.status(202).json({ ok: true });
  }),
);

/**
 * POST /api/auth/reset-password { token, password } → 200 { user } + a fresh
 * session cookie | 400 (bad body) | 410 RESET_LINK_INVALID (unknown, used or
 * expired). Failures count against authLimiter, so a token can't be guessed.
 */
authRouter.post(
  '/reset-password',
  authLimiter,
  validate(ResetPasswordSchema),
  asyncHandler(async (req, res, next) => {
    const result = await resetPassword(req.body as ResetPassword);
    if (!result) {
      return next({
        status: 410,
        message: 'This reset link has expired or was already used. Ask for a new one.',
        code: 'RESET_LINK_INVALID',
      });
    }
    setSessionCookie(res, result.token);
    res.json({ user: result.user });
  }),
);

/**
 * POST /api/auth/verify-email { token } → 200 { ok: true } | 410 VERIFY_LINK_INVALID.
 * Part of the dormant email-verification flow (AUTH_REQUIRE_VERIFIED_EMAIL).
 * Failures count toward authLimiter.
 */
authRouter.post(
  '/verify-email',
  authLimiter,
  validate(VerifyEmailSchema),
  asyncHandler(async (req, res, next) => {
    if (!(await verifyEmailToken((req.body as VerifyEmail).token))) {
      return next({
        status: 410,
        message: 'This confirmation link has expired or was already used. Ask for a new one.',
        code: 'VERIFY_LINK_INVALID',
      });
    }
    res.json({ ok: true });
  }),
);

/** POST /api/auth/resend-verification { email } → ALWAYS 202 { ok: true } (same rules as forgot-password). */
authRouter.post(
  '/resend-verification',
  emailSendLimiter,
  validate(EmailOnlySchema),
  asyncHandler(async (req, res) => {
    await sendVerification((req.body as EmailOnly).email);
    res.status(202).json({ ok: true });
  }),
);

/**
 * Owner-only: who may sign in with Google, and invites (D15, MD-0006). The
 * owner's admin page calls these. `authRequired` first, so an anonymous caller
 * gets 401 whatever the role; `requireRole('owner')` then 403s staff.
 */

/** GET /api/auth/access → 200 { access: 'anyone' | 'invite_only' } */
authRouter.get(
  '/access',
  authRequired,
  requireRole('owner'),
  asyncHandler(async (_req, res) => {
    res.json({ access: await signInAccess() });
  }),
);

/** PUT /api/auth/access { access } → 200 { access } | 400 */
authRouter.put(
  '/access',
  authRequired,
  requireRole('owner'),
  validate(SetSignInAccessSchema),
  asyncHandler(async (req, res) => {
    res.json({ access: await setSignInAccess((req.body as SetSignInAccess).access) });
  }),
);

/**
 * POST /api/auth/invites { email } → 201 { invite: { email } } | 409 EMAIL_TAKEN.
 * An invite is a staff user row with no password: that address can then sign in
 * with Google while the app is invite-only.
 */
authRouter.post(
  '/invites',
  authRequired,
  requireRole('owner'),
  validate(EmailOnlySchema),
  asyncHandler(async (req, res, next) => {
    try {
      const invite = await createInvite((req.body as EmailOnly).email);
      res.status(201).json({ invite: { email: invite.email } });
    } catch (err) {
      if (err instanceof EmailTakenError) {
        return next({
          status: 409,
          message: 'That address already has an account or an invite.',
          code: 'EMAIL_TAKEN',
        });
      }
      throw err;
    }
  }),
);
