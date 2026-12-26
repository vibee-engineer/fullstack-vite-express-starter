/**
 * visitor.ts — how an app with no sign-in knows which browser uploaded a file.
 *
 * The browser holds a random key in an httpOnly cookie; the database holds only
 * its hash, as the row's owner `visitor:<hash>`. The server adds the prefix, so
 * a request cannot name another owner. There is one cookie per key, so uploads
 * that run at the same time keep every key.
 *
 * Reading never sets a cookie: a key is made only when a file is created and
 * the browser has none. middleware/scope.ts decides what a visitor may do.
 */

import { randomInt } from 'node:crypto';

import type { Request, Response } from 'express';

import { hashToken, newSessionToken } from '../services/auth/password';
import { parseCookies } from './auth';

export const VISITOR_PREFIX = 'visitor:';

/** Only a `__Host-` name counts: a browser lets no other site plant that cookie. */
const NAME_PREFIX = '__Host-fv_';
/**
 * Always these, whatever a proxy says about http or https. Not the session
 * cookie's attributes: those answer a different question and may drop `Secure`
 * on http, which this key never may (without it the name is not `__Host-`).
 * The repo's nginx.conf reports `http` even behind TLS, so a choice made from
 * that header would fall back to a name any app on a shared domain can plant.
 * `Lax` is enough: the hosted preview's proxy rewrites it for its iframe. A
 * browser on http://localhost keeps `Secure` cookies (Chromium, Firefox).
 */
const KEY_COOKIE = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
  maxAge: 365 * 24 * 60 * 60 * 1000,
} as const;
const MAX_KEYS = 50;

export interface Visitor {
  /** The owner ids this browser holds. */
  ids: string[];
  /** Give the browser a new key and return its owner id. Only for creating a file. */
  mint(): string;
}

const ownerOf = (key: string) => `${VISITOR_PREFIX}${hashToken(key)}`;
const letters = (length: number) =>
  Array.from({ length }, () => String.fromCharCode(97 + randomInt(26))).join('');

export function readVisitor(req: Request, res: Response): Visitor {
  const ids = parseCookies(req.headers.cookie)
    .filter(([name]) => name.startsWith(NAME_PREFIX))
    .slice(0, MAX_KEYS)
    .map(([, key]) => ownerOf(key));
  return {
    ids,
    mint() {
      const key = newSessionToken();
      res.cookie(`${NAME_PREFIX}${letters(8)}`, key, KEY_COOKIE);
      const id = ownerOf(key);
      ids.push(id);
      return id;
    },
  };
}
