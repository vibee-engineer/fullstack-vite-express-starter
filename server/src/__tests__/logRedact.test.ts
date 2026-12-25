/**
 * logRedact.test.ts — the request logger must never write the secrets that ride in
 * request headers: the session cookie, a bearer token, and the preview test
 * sign-in's token (header X-Fdev-Preview-Test).
 */

import { Writable } from 'node:stream';

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { PREVIEW_TEST_HEADER } from '../env';
import { REQUEST_LOG_REDACT } from '../middleware/log-redact';

describe('REQUEST_LOG_REDACT', () => {
  it('keeps the preview test token, the session cookie and a bearer token out of a request log line', () => {
    let out = '';
    const sink = new Writable({
      write(chunk, _enc, done) {
        out += chunk.toString();
        done();
      },
    });
    const log = pino({ redact: REQUEST_LOG_REDACT }, sink);
    log.info(
      {
        req: {
          method: 'POST',
          url: '/auth/google/preview-test',
          headers: {
            [PREVIEW_TEST_HEADER]: 'the-preview-token-0123456789abcdef0123456789',
            cookie: 'session=live-session-token',
            authorization: 'Bearer live-bearer',
            host: 'app.test',
          },
        },
        res: { headers: { 'set-cookie': ['session=new-session-token'] } },
      },
      'request completed',
    );
    expect(out).toContain('/auth/google/preview-test'); // the line itself is still written
    expect(out).toContain('app.test');
    for (const secret of [
      'the-preview-token',
      'live-session-token',
      'live-bearer',
      'new-session-token',
    ]) {
      expect(out).not.toContain(secret);
    }
  });
});
