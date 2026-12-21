/**
 * shared/src/schemas/auth.ts — auth wire contracts (client + server).
 *
 * The starter ships email + password auth with two roles (owner / staff). Keep
 * it dead simple for non-technical owners: an email and a password, no OAuth
 * dance required. Passwords are never returned; the session lives in an
 * httpOnly cookie the client cannot read.
 */

import { z } from 'zod';

/** Roles. `owner` is the business owner (full access); `staff` is an invited user. */
export const USER_ROLES = ['owner', 'staff'] as const;
export const UserRoleSchema = z.enum(USER_ROLES);

/** The authenticated user as returned by /api/auth/me and /login. No password. */
export const AuthUserSchema = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string().nullable(),
  role: UserRoleSchema,
});

/** The one password rule: register and reset-password both use it. */
export const PasswordSchema = z.string().min(8, 'Password must be at least 8 characters').max(200);

/** POST /api/auth/register body. */
export const RegisterSchema = z.object({
  email: z.string().trim().email('Enter a valid email'),
  password: PasswordSchema,
  name: z.string().trim().min(1).max(120).optional(),
});

/** POST /api/auth/login body. */
export const LoginSchema = z.object({
  email: z.string().trim().email('Enter a valid email'),
  password: z.string().min(1, 'Password is required').max(200),
});

/** POST /api/auth/forgot-password and /resend-verification body. */
export const EmailOnlySchema = z.object({
  email: z.string().trim().email('Enter a valid email'),
});

/** POST /api/auth/reset-password body. The token comes from the emailed link's #fragment. */
export const ResetPasswordSchema = z.object({
  token: z.string().min(16).max(256),
  password: PasswordSchema,
});

/** POST /api/auth/verify-email body. */
export const VerifyEmailSchema = z.object({
  token: z.string().min(16).max(256),
});

/**
 * Who may sign in with Google (D15, MD-0006): `anyone` with a Google account (the
 * default), or `invite_only` only: an address that already has a user row. Both the
 * server and the owner's admin page use this list.
 */
export const SIGN_IN_ACCESS = ['anyone', 'invite_only'] as const;
export const SignInAccessSchema = z.enum(SIGN_IN_ACCESS);

/** PUT /api/auth/access body. */
export const SetSignInAccessSchema = z.object({ access: SignInAccessSchema });
