/**
 * access.ts: how this app knows who is using it. Read by the client and the server.
 */

/**
 * How the app knows who is signed in (client/src/auth owns the answer in the
 * browser).
 *
 * Changing this constant alone protects no route: App.tsx attaches nothing in
 * any mode. To guard a layout, give its route `loader: requireSession` (see the
 * example in App.tsx).
 *
 *   'none'    No sign-in. The default.
 *   'demo'    A built-in demo persona, read synchronously from this browser,
 *             with no network call, so a demo never waits. Switch to 'server'
 *             when real sign-in lands.
 *   'server'  GET /api/auth/me decides (200 signed in, 401 signed out).
 */
export type AuthMode = 'none' | 'demo' | 'server';

export const AUTH_MODE: AuthMode = 'none';
