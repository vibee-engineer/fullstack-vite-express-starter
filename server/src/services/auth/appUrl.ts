/**
 * appUrl.ts — the ONE place a link in an email gets its base.
 *
 * The base is the app's configured public origin (APP_URL, then ALLOWED_ORIGIN),
 * NEVER the request's Host or X-Forwarded-Host header: those come from whoever
 * sends the request, so a forged Host on "forgot password" would mail the victim
 * a reset link that points at the attacker's server (reset poisoning).
 *
 * In production a localhost base is a misconfiguration (the preview or publish
 * did not give the server its public origin): the caller gets `null`, logs it,
 * and sends nothing, instead of mailing a link that cannot work.
 */

import { env } from '../../env';

const LOCAL_HOST = /^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$)/i;

/** The origin, no trailing slash, or `null` when there is none we can trust. */
export function publicBaseUrl(): string | null {
  for (const raw of [env.APP_URL, env.ALLOWED_ORIGIN]) {
    const value = (raw ?? '').trim();
    if (!value) continue;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      continue; // a typo in APP_URL falls through to ALLOWED_ORIGIN
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    if (env.NODE_ENV === 'production' && LOCAL_HOST.test(url.hostname)) return null;
    return url.origin;
  }
  return null;
}
