/**
 * access.ts: who may use this app. Read by the client and the server.
 *
 * Before choosing a value here, check that the app has a real sign-in: a screen
 * where a person can sign in, and an account they can sign in with.
 */

/**
 * How the app knows who is signed in (client/src/auth owns the answer in the
 * browser; the server reads it through `signInOn()` in server/src/env.ts).
 *
 * In the browser, changing this constant alone protects no route: App.tsx
 * attaches nothing in any mode. To guard a layout, give its route
 * `loader: requireSession` (see the example in App.tsx).
 *
 *   'none'    No sign-in. The server refuses to sign anyone in or up. Each
 *             visitor sees and deletes the files of their own browser; anyone
 *             with a file's link can open it.
 *   'demo'    A built-in demo persona, read synchronously from this browser,
 *             with no network call, so a demo never waits. Switch to 'server'
 *             when real sign-in lands. The server treats it like 'server'.
 *   'server'  GET /api/auth/me decides (200 signed in, 401 signed out).
 *             The default.
 */
export type AuthMode = 'none' | 'demo' | 'server';

export const AUTH_MODE: AuthMode = 'server';

/**
 * Who may download an uploaded file in an app with sign-in.
 *
 *   'signed-in'  Only the person who uploaded it, signed in. The default.
 *   'anyone'     Anyone who has the file's link. Only when the owner of the app
 *                asked for public files. Listing, details, upload and delete
 *                still need sign-in.
 */
export type FileDownloads = 'signed-in' | 'anyone';

export const FILE_DOWNLOADS: FileDownloads = 'signed-in';

/** Places the build check asked about that are NOT a sign-in. Copy each line exactly as asked. */
export const NOT_SIGN_IN: readonly string[] = [];
