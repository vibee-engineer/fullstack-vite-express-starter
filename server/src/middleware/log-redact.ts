/**
 * log-redact.ts — what the request logger (pino-http, app.ts) must never write:
 * the session cookie (also `set-cookie` on the way out), a bearer token, and the
 * preview test sign-in's secret header. The one list; app.ts and its test import it.
 */

import { PREVIEW_TEST_HEADER } from '../env';

export const REQUEST_LOG_REDACT = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  `req.headers["${PREVIEW_TEST_HEADER}"]`,
];
