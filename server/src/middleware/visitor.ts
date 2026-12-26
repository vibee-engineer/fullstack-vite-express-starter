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
import { parseCookies, sessionCookieOptions } from './auth';

export const VISITOR_PREFIX = 'visitor:';

/** Over https only a `__Host-` name counts: no other site can plant that cookie. */
const HTTPS_NAME = '__Host-fv_';
const HTTP_NAME = 'fv_';
const MAX_KEYS = 50;
const KEY_AGE_MS = 365 * 24 * 60 * 60 * 1000;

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
  const options = sessionCookieOptions(res);
  const prefix = options.secure ? HTTPS_NAME : HTTP_NAME;
  const ids = parseCookies(req.headers.cookie)
    .filter(([name]) => name.startsWith(prefix))
    .slice(0, MAX_KEYS)
    .map(([, key]) => ownerOf(key));
  return {
    ids,
    mint() {
      const key = newSessionToken();
      res.cookie(`${prefix}${letters(8)}`, key, { ...options, maxAge: KEY_AGE_MS });
      const id = ownerOf(key);
      ids.push(id);
      return id;
    },
  };
}
