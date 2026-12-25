/**
 * appUrl.ts — the ONE place a link in an email gets its base.
 *
 * The base is the app's configured public origin (APP_URL, then ALLOWED_ORIGIN),
 * NEVER the request's Host or X-Forwarded-Host header: those come from whoever
 * sends the request, so a forged Host on "forgot password" would mail the victim
 * a reset link that points at the attacker's server (reset poisoning).
 *
 * The one exception is `requestOrigin`, for Google sign-in's `redirect_uri`
 * (MD-0011): one running app answers on `<slug>.foundingdev.com` and on a custom
 * domain, so the return address must be the host the person is on. That is safe
 * there, and not in an email, because the broker accepts a `redirect_uri` only on
 * this app's own hosts, and the flow cookie that must come back with the code is
 * host-only: a forged header can only send a code somewhere the attacker has no cookie.
 *
 * In production a localhost base is a misconfiguration (the preview or publish
 * did not give the server its public origin): the caller gets `null`, logs it,
 * and sends nothing, instead of mailing a link that cannot work.
 */

import type { IncomingHttpHeaders } from 'node:http';

import { env } from '../../env';

const LOCAL_HOST = /^(localhost|127\.|0\.0\.0\.0|\[?::1\]?$)/i;

/** A local hostname is never a public origin in production. */
const isUntrustedLocal = (hostname: string): boolean =>
  env.NODE_ENV === 'production' && LOCAL_HOST.test(hostname);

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
    if (isUntrustedLocal(url.hostname)) return null;
    return url.origin;
  }
  return null;
}

/** `hostname[:port]` and nothing else: no scheme, path, userinfo, spaces or list. */
const PLAIN_HOST = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i;

function firstValue(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  return (raw ?? '').split(',')[0]!.trim();
}

/**
 * The origin the person's browser is on, for Google sign-in's `redirect_uri`
 * (MD-0011; why that is safe is in the header). The host is the first value of
 * `X-Forwarded-Host` (the preview edge puts the browser's address there and the
 * machine's own fly.dev name in Host), else `Host`. https, except `http` for a
 * local host (`localhost`, a dev origin). A host that is not a plain
 * `hostname[:port]`, or a local host in production, falls back to
 * `publicBaseUrl()`. NEVER use this for a link in an email.
 */
export function requestOrigin(req: { headers: IncomingHttpHeaders }): string | null {
  const host = firstValue(req.headers['x-forwarded-host']) || firstValue(req.headers.host);
  if (!PLAIN_HOST.test(host)) return publicBaseUrl();
  const hostname = host.replace(/:\d+$/, '');
  if (isUntrustedLocal(hostname)) return publicBaseUrl();
  try {
    return new URL(`${LOCAL_HOST.test(hostname) ? 'http' : 'https'}://${host}`).origin;
  } catch {
    return publicBaseUrl();
  }
}
