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
import {
  EmailOnlySchema,
  LoginSchema,
  RegisterSchema,
  ResetPasswordSchema,
} from '@shared/schemas/auth';
import type { EmailOnly, Login, Register, ResetPassword } from '@shared/types';

import { asyncHandler } from '../middleware/async-handler';
import {
  authRequired,
  clearSessionCookie,
  readSessionCookie,
  setSessionCookie,
} from '../middleware/auth';
import { authLimiter, emailSendLimiter } from '../middleware/rate-limit';
import { validate } from '../middleware/validate';
import { EmailTakenError, login, logout, register } from '../services/auth';
import { requestPasswordReset, resetPassword } from '../services/auth/passwordReset';

export const authRouter = Router();

/** POST /api/auth/register → 201 { user } + session cookie */
authRouter.post(
  '/register',
  authLimiter,
  validate(RegisterSchema),
  asyncHandler(async (req, res, next) => {
    try {
      const result = await register(req.body as Register);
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
    const result = await login(req.body as Login);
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
