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
 * rest are ours (`invite_required`: the app is invite-only and this address has no row; `app_blocked`: the broker refused a blocked app). Anything else the broker sends becomes `sign_in_failed`.
 */
export const GOOGLE_SIGN_IN_ERRORS = {
  sign_in_disabled: 'Sign-in is turned off for this app.',
  domain_not_allowed: 'That Google account is not allowed to sign in here. Use your work account.',
  invite_required: 'Ask the owner for an invite.',
  app_blocked: "Sign-in isn't available for this app.", // no reason is given, so no "try again"
  sign_in_failed: 'Google sign-in did not work. Try again.',
} as const;

export type GoogleSignInErrorCode = keyof typeof GOOGLE_SIGN_IN_ERRORS;

/**
 * The words on the sign-in page around the button (design review DR4, DR5), in one
 * place. The error messages above are the other half; the client imports both.
 */
export const GOOGLE_SIGN_IN_COPY = {
  /** Inside the preview frame, after the new tab opened. */
  finishInNewTab: "Finish signing in in the new tab. This page updates when you're done.",
  /** The frame still sees no session after the person came back. */
  stillSignedOut: 'Still not signed in here?',
  openApp: 'Open your app in a new tab.',
  /** Under the button: Google's consent screen names Founding Dev. */
  handledBy: 'Sign-in is handled securely by Founding Dev.',
} as const;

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
 * The refusal codes the broker may send that the app passes on to the agent (the
 * preview-test route's 502 body, MD-0027). An allow-list: anything else the broker
 * says is never echoed. `app_blocked` is also shown to a person (see above).
 */
export const BROKER_REFUSAL_CODES = [
  'preview_only',
  'invalid_client',
  'sign_in_disabled',
  'app_blocked',
  'temporarily_unavailable',
] as const;

export type BrokerRefusalCode = (typeof BROKER_REFUSAL_CODES)[number];

/** A broker `error` value → an allowed refusal code, or `undefined` for anything else (never the raw string). */
export function brokerRefusalCode(raw: unknown): BrokerRefusalCode | undefined {
  return typeof raw === 'string' && (BROKER_REFUSAL_CODES as readonly string[]).includes(raw)
    ? (raw as BrokerRefusalCode)
    : undefined;
}

/**
 * A Google sign-in failure that carries the code the sign-in page shows. When the
 * broker itself refused, `brokerCode` also carries WHICH allowed refusal it was,
 * for the one caller that tells the agent (the preview-test route). Thrown by the
 * HTTP flow and by `googleLink.signInWithGoogle` (for example the invite-only
 * rule); the callback route turns `code` into `googleSignInFailurePath`.
 */
export class GoogleSignInError extends Error {
  constructor(
    public readonly code: GoogleSignInErrorCode,
    public readonly brokerCode?: BrokerRefusalCode,
  ) {
    super(code);
    this.name = 'GoogleSignInError';
  }
}
