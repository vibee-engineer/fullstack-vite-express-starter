/**
 * googleSso.test.ts (routes) — "Continue with Google" through Express against a
 * stubbed broker: a real local HTTP server that records what the app sends it.
 * `googleLink` (the user, the link table, roles) is another task's module and is
 * mocked here: these tests cover the HTTP flow only.
 */

import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../app';
import { env } from '../../env';
import { GoogleSignInError } from '../../services/auth/googleSso';

const signInWithGoogle = vi.hoisted(() => vi.fn());
vi.mock('../../services/auth/googleLink', () => ({ signInWithGoogle }));

const app = createApp();

// ── the stubbed broker ───────────────────────────────────────────────────────
type Reply = { status: number; body: unknown };
const IDENTITY = {
  sub: 'per-app-sub-1',
  email: 'ann@acme.com',
  email_verified: true,
  name: 'Ann',
  picture: null,
};
let reply: Reply;
let tokenCalls: { url: string; body: Record<string, string> }[];
let broker: http.Server;
let brokerUrl: string;

beforeAll(async () => {
  broker = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      tokenCalls.push({ url: req.url ?? '', body: JSON.parse(raw || '{}') });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => broker.listen(0, '127.0.0.1', r));
  brokerUrl = `http://127.0.0.1:${(broker.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => broker.close(() => r())));

beforeEach(() => {
  reply = { status: 200, body: IDENTITY };
  tokenCalls = [];
  env.FDEV_AUTH_URL = `${brokerUrl}/`; // a trailing slash must not double up
  env.FDEV_AUTH_APP_ID = 'app_123';
  env.FDEV_AUTH_APP_SECRET = 'app-secret-value';
  env.APP_URL = 'https://app.acme.test';
  signInWithGoogle.mockReset();
  signInWithGoogle.mockResolvedValue({
    user: { id: 'u1', email: 'ann@acme.com', name: 'Ann', role: 'owner' },
    token: 'session-token-1',
    expiresAt: new Date(Date.now() + 1000),
  });
});
afterEach(() => {
  env.FDEV_AUTH_URL = undefined;
  env.FDEV_AUTH_APP_ID = undefined;
  env.FDEV_AUTH_APP_SECRET = undefined;
  env.APP_URL = undefined;
});

// ── helpers ──────────────────────────────────────────────────────────────────
const setCookies = (res: request.Response): string[] => {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
};
const flowCookieHeader = (res: request.Response) =>
  setCookies(res).find((c) => c.startsWith('fdev_google_flow='));

/** Do the start step; return what the browser would hold afterwards. */
async function start() {
  const res = await request(app).get('/auth/google/start').expect(302);
  const location = new URL(res.headers.location!);
  const flow = flowCookieHeader(res)!;
  const value = flow.split(';')[0]!.slice('fdev_google_flow='.length);
  const [state, verifier] = value.split('.') as [string, string];
  return { res, location, flow, cookie: `fdev_google_flow=${value}`, state, verifier };
}

const callback = (cookie: string | null, query: Record<string, string>) => {
  const r = request(app).get('/auth/google/callback').query(query);
  return cookie ? r.set('Cookie', cookie) : r;
};

const sessionCookieOf = (res: request.Response) =>
  setCookies(res).find((c) => c.startsWith('session='));

// ── tests ────────────────────────────────────────────────────────────────────
describe('off by default', () => {
  it.each([
    ['FDEV_AUTH_URL', () => (env.FDEV_AUTH_URL = undefined)],
    ['FDEV_AUTH_APP_ID', () => (env.FDEV_AUTH_APP_ID = undefined)],
    ['FDEV_AUTH_APP_SECRET', () => (env.FDEV_AUTH_APP_SECRET = '  ')],
  ])('404s both routes and reports no Google when %s is missing', async (_name, unset) => {
    unset();
    await request(app).get('/auth/google/start').expect(404);
    await request(app).get('/auth/google/callback').query({ code: 'c', state: 's' }).expect(404);
    const res = await request(app).get('/api/auth/providers').expect(200);
    expect(res.body).toEqual({ google: false });
  });

  it('reports Google on when all three are set', async () => {
    const res = await request(app).get('/api/auth/providers').expect(200);
    expect(res.body).toEqual({ google: true });
  });
});

describe('GET /auth/google/start', () => {
  it('redirects to the broker with app id, our callback, state and an S256 challenge', async () => {
    const { res, location, state, verifier } = await start();
    expect(`${location.origin}${location.pathname}`).toBe(
      `${brokerUrl}/api/app-auth/google/authorize`,
    );
    const q = location.searchParams;
    expect(q.get('app_id')).toBe('app_123');
    expect(q.get('redirect_uri')).toBe('https://app.acme.test/auth/google/callback');
    expect(q.get('state')).toBe(state);
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(verifier.length).toBeGreaterThanOrEqual(43); // RFC 7636 minimum
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('keeps the verifier and the app secret out of the URL', async () => {
    const { res, verifier } = await start();
    expect(res.headers.location).not.toContain(verifier);
    expect(res.headers.location).not.toContain('app-secret-value');
  });

  it('sets a short, httpOnly, path-scoped, Lax flow cookie', async () => {
    const { flow } = await start();
    expect(flow).toMatch(/HttpOnly/i);
    expect(flow).toMatch(/Path=\/auth\/google(;|$)/);
    expect(flow).toMatch(/SameSite=Lax/i);
    expect(flow).toMatch(/Max-Age=600/);
    expect(flow).not.toMatch(/Secure/i); // plain http request
  });

  it('marks the flow cookie Secure behind an HTTPS proxy', async () => {
    const res = await request(app)
      .get('/auth/google/start')
      .set('X-Forwarded-Proto', 'https')
      .expect(302);
    expect(flowCookieHeader(res)).toMatch(/Secure/);
  });

  it('builds redirect_uri from the configured origin, never from a forged Host', async () => {
    const res = await request(app).get('/auth/google/start').set('Host', 'evil.test').expect(302);
    const uri = new URL(res.headers.location!).searchParams.get('redirect_uri');
    expect(uri).toBe('https://app.acme.test/auth/google/callback');
  });

  it('is a different state and verifier every time', async () => {
    const a = await start();
    const b = await start();
    expect(a.state).not.toBe(b.state);
    expect(a.verifier).not.toBe(b.verifier);
  });

  it('shows the generic failure, not a crash, when no trusted origin is configured', async () => {
    env.APP_URL = undefined;
    env.ALLOWED_ORIGIN = 'not a url';
    try {
      const res = await request(app).get('/auth/google/start').expect(302);
      expect(res.headers.location).toBe('/login?google_error=sign_in_failed');
      expect(flowCookieHeader(res)).toBeUndefined();
    } finally {
      env.ALLOWED_ORIGIN = 'http://localhost:8888';
    }
  });
});

describe('GET /auth/google/callback: success', () => {
  it('redeems the code at the broker with the verifier, starts the session, goes home', async () => {
    const { cookie, state, verifier } = await start();
    const res = await callback(cookie, { code: 'one-time-code', state }).expect(302);

    expect(tokenCalls).toEqual([
      {
        url: '/api/app-auth/token',
        body: {
          app_id: 'app_123',
          app_secret: 'app-secret-value',
          code: 'one-time-code',
          code_verifier: verifier,
          redirect_uri: 'https://app.acme.test/auth/google/callback',
        },
      },
    ]);
    expect(signInWithGoogle).toHaveBeenCalledWith(IDENTITY);
    expect(res.headers.location).toBe('/');
    expect(sessionCookieOf(res)).toMatch(/^session=session-token-1;.*HttpOnly/i);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('clears the flow cookie, so a callback URL cannot be replayed', async () => {
    const { cookie, state } = await start();
    const res = await callback(cookie, { code: 'c', state }).expect(302);
    expect(flowCookieHeader(res)).toMatch(/fdev_google_flow=;.*Expires=Thu, 01 Jan 1970/);
  });
});

describe('GET /auth/google/callback: the app refuses', () => {
  const FAILED = '/login?google_error=sign_in_failed';

  it('a state that is not the cookie’s: no broker call, no session', async () => {
    const { cookie } = await start();
    const res = await callback(cookie, { code: 'c', state: 'someone-elses-state' }).expect(302);
    expect(res.headers.location).toBe(FAILED);
    expect(tokenCalls).toHaveLength(0);
    expect(signInWithGoogle).not.toHaveBeenCalled();
    expect(sessionCookieOf(res)).toBeUndefined();
  });

  it('no flow cookie at all (expired, or another browser)', async () => {
    const { state } = await start();
    const res = await callback(null, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe(FAILED);
    expect(tokenCalls).toHaveLength(0);
  });

  it('a missing state or a missing code', async () => {
    const { cookie, state } = await start();
    expect((await callback(cookie, { code: 'c' })).headers.location).toBe(FAILED);
    expect((await callback(cookie, { state })).headers.location).toBe(FAILED);
    expect(tokenCalls).toHaveLength(0);
  });

  it('the broker answering 400 or 401 (reused or expired code, wrong secret)', async () => {
    for (const status of [400, 401]) {
      reply = { status, body: { error: 'invalid_code' } };
      const { cookie, state } = await start();
      const res = await callback(cookie, { code: 'c', state }).expect(302);
      expect(res.headers.location).toBe(FAILED);
      expect(sessionCookieOf(res)).toBeUndefined();
    }
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('a 200 whose body is not an identity', async () => {
    reply = { status: 200, body: { email: 'ann@acme.com' } };
    const { cookie, state } = await start();
    const res = await callback(cookie, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe(FAILED);
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('the broker being unreachable', async () => {
    env.FDEV_AUTH_URL = 'http://127.0.0.1:1'; // nothing listens on port 1
    const { cookie, state } = await start();
    const res = await callback(cookie, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe(FAILED);
  });

  it('the user step failing: generic message, no session', async () => {
    signInWithGoogle.mockRejectedValue(new Error('db down'));
    const { cookie, state } = await start();
    const res = await callback(cookie, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe(FAILED);
    expect(sessionCookieOf(res)).toBeUndefined();
  });

  it('keeps a specific code the user step throws (the invite-only rule uses this)', async () => {
    signInWithGoogle.mockRejectedValue(new GoogleSignInError('domain_not_allowed'));
    const { cookie, state } = await start();
    const res = await callback(cookie, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe('/login?google_error=domain_not_allowed');
    expect(sessionCookieOf(res)).toBeUndefined();
  });
});

describe('GET /auth/google/callback: the broker refuses', () => {
  it.each([
    ['sign_in_disabled', 'sign_in_disabled'],
    ['domain_not_allowed', 'domain_not_allowed'],
    ['access_denied', 'sign_in_failed'], // any other code: generic
    ['<script>alert(1)</script>', 'sign_in_failed'], // never reflected
  ])('?error=%s shows %s and calls nothing', async (error, shown) => {
    const { cookie, state } = await start();
    const res = await callback(cookie, { error, state }).expect(302);
    expect(res.headers.location).toBe(`/login?google_error=${shown}`);
    expect(tokenCalls).toHaveLength(0);
    expect(signInWithGoogle).not.toHaveBeenCalled();
    expect(sessionCookieOf(res)).toBeUndefined();
  });

  it('an ?error with a state that is not ours is the generic failure, not the broker’s code', async () => {
    const { cookie } = await start();
    const res = await callback(cookie, { error: 'sign_in_disabled', state: 'forged' }).expect(302);
    expect(res.headers.location).toBe('/login?google_error=sign_in_failed');
  });
});
