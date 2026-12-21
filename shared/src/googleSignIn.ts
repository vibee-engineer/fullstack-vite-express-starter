/**
 * googleSignIn.ts — what the server and the client both need to agree on for
 * "Continue with Google": the browser paths, the error codes a person can be
 * shown, and the one message for each. The single owner of that list; the
 * server (services/auth/googleSso.ts, routes/googleSso.ts) and the client
 * (auth/GoogleSignIn.tsx) import it and never repeat it.
 */

/** Where the server's Google routes live. Outside `/api`: the callback is a top-level browser GET. */
export const GOOGLE_AUTH_BASE_PATH = '/auth/google';
/** The button's link. */
export const GOOGLE_START_PATH = `${GOOGLE_AUTH_BASE_PATH}/start`;
/** Founding Dev's broker sends the browser back here (`<app origin>` + this path). */
export const GOOGLE_CALLBACK_PATH = `${GOOGLE_AUTH_BASE_PATH}/callback`;

/** The sign-in page a failed attempt returns to, and the query parameter that carries the code. */
export const SIGN_IN_PATH = '/login';
export const GOOGLE_ERROR_PARAM = 'google_error';

/**
 * Every failure a person can be shown, with its plain message.
 * `sign_in_disabled` and `domain_not_allowed` are the broker's own codes; the
 * rest are ours (`invite_required`: the app is invite-only and this address has no row). Anything else the broker sends becomes `sign_in_failed`.
 */
export const GOOGLE_SIGN_IN_ERRORS = {
  sign_in_disabled: 'Sign-in is turned off for this app.',
  domain_not_allowed: 'That Google account is not allowed to sign in here. Use your work account.',
  invite_required: 'Ask the owner for an invite.',
  sign_in_failed: 'Google sign-in did not work. Try again.',
} as const;

export type GoogleSignInErrorCode = keyof typeof GOOGLE_SIGN_IN_ERRORS;

/** A code from outside (a broker `error` parameter, a URL) → a known code, or the generic one. */
export function googleSignInErrorCode(raw: string | null | undefined): GoogleSignInErrorCode {
  return raw && Object.hasOwn(GOOGLE_SIGN_IN_ERRORS, raw)
    ? (raw as GoogleSignInErrorCode)
    : 'sign_in_failed';
}

/** Where the callback sends the browser after a failure: the sign-in page, with the code. */
export function googleSignInFailurePath(code: GoogleSignInErrorCode): string {
  return `${SIGN_IN_PATH}?${GOOGLE_ERROR_PARAM}=${code}`;
}

/**
 * A Google sign-in failure that carries the code the sign-in page shows.
 * Thrown by the HTTP flow and by `googleLink.signInWithGoogle` (for example the
 * invite-only rule); the callback route turns it into `googleSignInFailurePath`.
 */
export class GoogleSignInError extends Error {
  constructor(public readonly code: GoogleSignInErrorCode) {
    super(code);
    this.name = 'GoogleSignInError';
  }
}
