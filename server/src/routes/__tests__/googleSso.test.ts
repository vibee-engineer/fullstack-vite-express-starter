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
import { TEST_APP_ID } from '../../__tests__/brokerApp';
import { logger } from '../../logger';
import {
  createMemoryAuthRepository,
  setAuthRepository,
  type AuthRepository,
} from '../../repositories/authRepository';
import { GoogleSignInError } from '@shared/googleSignIn';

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
  env.FDEV_AUTH_APP_ID = TEST_APP_ID;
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
  env.FDEV_PREVIEW_TEST_TOKEN = undefined;
});

// ── helpers ──────────────────────────────────────────────────────────────────
const setCookies = (res: request.Response): string[] => {
  const raw = res.headers['set-cookie'] as string[] | string | undefined;
  return Array.isArray(raw) ? raw : raw ? [raw] : [];
};
const flowCookieHeader = (res: request.Response) =>
  setCookies(res).find((c) => c.startsWith('fdev_google_flow='));

const HOST = 'app.acme.test';

/** Do the start step on `headers`; return what the browser would hold afterwards. */
async function start(headers: Record<string, string> = { Host: HOST }) {
  const res = await request(app).get('/auth/google/start').set(headers).expect(302);
  const location = new URL(res.headers.location!);
  const flow = flowCookieHeader(res)!;
  const value = flow.split(';')[0]!.slice('fdev_google_flow='.length);
  const [state, verifier, origin] = value.split('.') as [string, string, string];
  return { res, location, flow, cookie: `fdev_google_flow=${value}`, state, verifier, origin };
}

const redirectUriOf = (location: URL) => location.searchParams.get('redirect_uri');

const callback = (
  cookie: string | null,
  query: Record<string, string>,
  headers: Record<string, string> = { Host: HOST },
) => {
  const r = request(app).get('/auth/google/callback').query(query).set(headers);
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
    expect(q.get('app_id')).toBe(TEST_APP_ID);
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
    expect(flow).not.toMatch(/Domain=/i); // host-only: it must come back on the host it was set on
  });

  it('marks the flow cookie Secure behind an HTTPS proxy', async () => {
    const res = await request(app)
      .get('/auth/google/start')
      .set('X-Forwarded-Proto', 'https')
      .expect(302);
    expect(flowCookieHeader(res)).toMatch(/Secure/);
  });

  it('is a different state and verifier every time', async () => {
    const a = await start();
    const b = await start();
    expect(a.state).not.toBe(b.state);
    expect(a.verifier).not.toBe(b.verifier);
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
          app_id: TEST_APP_ID,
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

  it('a /token refusal with app_blocked shows the blocked message (MD-0027)', async () => {
    reply = { status: 401, body: { error: 'app_blocked' } };
    const { cookie, state } = await start();
    const res = await callback(cookie, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe('/login?google_error=app_blocked');
    expect(sessionCookieOf(res)).toBeUndefined();
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it.each([
    'sign_in_disabled',
    'preview_only',
    'invalid_client',
    'temporarily_unavailable',
    'whatever',
  ])(
    'a /token refusal with %s stays the generic message (D1): only app_blocked is told apart',
    async (error) => {
      reply = { status: 401, body: { error } };
      const { cookie, state } = await start();
      const res = await callback(cookie, { code: 'c', state }).expect(302);
      expect(res.headers.location).toBe(FAILED);
    },
  );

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

  it('shows invite_required when the user step refuses a stranger (invite-only)', async () => {
    signInWithGoogle.mockRejectedValue(new GoogleSignInError('invite_required'));
    const { cookie, state } = await start();
    const res = await callback(cookie, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe('/login?google_error=invite_required');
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
    ['app_blocked', 'app_blocked'], // MD-0027: its own plain message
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

describe('redirect_uri follows the host the person is on (MD-0011)', () => {
  const callbackOn = (origin: string) => `${origin}/auth/google/callback`;

  it('uses X-Forwarded-Host over Host (the preview edge sends the fly name as Host)', async () => {
    const { location } = await start({
      Host: 'fdev-abc123.fly.dev',
      'X-Forwarded-Host': 'my-app.foundingdev.com',
    });
    expect(redirectUriOf(location)).toBe(callbackOn('https://my-app.foundingdev.com'));
  });

  it('takes the first value of a forwarded list', async () => {
    const { location } = await start({
      Host: 'fdev-abc123.fly.dev',
      'X-Forwarded-Host': 'shop.acme.test, proxy.internal',
    });
    expect(redirectUriOf(location)).toBe(callbackOn('https://shop.acme.test'));
  });

  it('uses plain Host when there is no forwarded host', async () => {
    const { location } = await start({ Host: 'custom.acme.test' });
    expect(redirectUriOf(location)).toBe(callbackOn('https://custom.acme.test'));
  });

  it('is https for a public host and http for localhost and loopback, port kept', async () => {
    expect(redirectUriOf((await start({ Host: 'app.acme.test:8443' })).location)).toBe(
      callbackOn('https://app.acme.test:8443'),
    );
    expect(redirectUriOf((await start({ Host: 'localhost:8888' })).location)).toBe(
      callbackOn('http://localhost:8888'),
    );
    expect(redirectUriOf((await start({ Host: '127.0.0.1:3001' })).location)).toBe(
      callbackOn('http://127.0.0.1:3001'),
    );
  });

  it.each([
    ['a path', 'evil.test/steal'],
    ['userinfo', 'user@evil.test'],
    ['a scheme', 'https://evil.test'],
    ['a space', 'evil test'],
    ['a bad port', 'evil.test:99x'],
  ])('a host with %s falls back to the configured origin', async (_name, host) => {
    const { location } = await start({ Host: HOST, 'X-Forwarded-Host': host });
    expect(redirectUriOf(location)).toBe(callbackOn('https://app.acme.test')); // env.APP_URL
  });

  it('a local host in production is not trusted: falls back to the configured origin', async () => {
    const was = env.NODE_ENV;
    env.NODE_ENV = 'production';
    try {
      const { location } = await start({ Host: 'localhost:8888' });
      expect(redirectUriOf(location)).toBe(callbackOn('https://app.acme.test'));
    } finally {
      env.NODE_ENV = was;
    }
  });

  it('fails with the generic message when the host is unusable and nothing is configured', async () => {
    env.APP_URL = undefined;
    env.ALLOWED_ORIGIN = 'not a url';
    try {
      const res = await request(app)
        .get('/auth/google/start')
        .set({ Host: 'evil.test/steal' })
        .expect(302);
      expect(res.headers.location).toBe('/login?google_error=sign_in_failed');
      expect(flowCookieHeader(res)).toBeUndefined();
    } finally {
      env.ALLOWED_ORIGIN = 'http://localhost:8888';
    }
  });

  it('redeems with the SAME redirect_uri the flow started with, whatever host the callback arrives on', async () => {
    const { cookie, state, location } = await start({
      Host: 'fdev-abc123.fly.dev',
      'X-Forwarded-Host': 'my-app.foundingdev.com',
    });
    await callback(cookie, { code: 'c', state }, { Host: 'fdev-abc123.fly.dev' }).expect(302);
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0]!.body.redirect_uri).toBe(redirectUriOf(location));
    expect(tokenCalls[0]!.body.redirect_uri).toBe(callbackOn('https://my-app.foundingdev.com'));
  });

  it('a flow cookie whose origin was tampered with cannot redeem anything for another host', async () => {
    const { cookie, state } = await start();
    const [name, value] = cookie.split('=') as [string, string];
    const [st, verifier] = value.split('.') as [string, string];
    const forged = `${name}=${st}.${verifier}.${Buffer.from('javascript:alert(1)').toString('base64url')}`;
    const res = await callback(forged, { code: 'c', state }).expect(302);
    expect(res.headers.location).toBe('/login?google_error=sign_in_failed');
    expect(tokenCalls).toHaveLength(0);
  });

  it("a host outside the app's own list is refused by the broker: generic failure, no session", async () => {
    reply = { status: 400, body: { error: 'redirect_uri_not_allowed' } };
    const { cookie, state } = await start({ Host: 'attacker.test' });
    const res = await callback(cookie, { code: 'c', state }, { Host: 'attacker.test' }).expect(302);
    expect(tokenCalls[0]!.body.redirect_uri).toBe(callbackOn('https://attacker.test'));
    expect(res.headers.location).toBe('/login?google_error=sign_in_failed');
    expect(sessionCookieOf(res)).toBeUndefined();
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });
});

describe('POST /auth/google/preview-test (MD-0023, MD-0024)', () => {
  const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90'; // 64 hex = 32 bytes
  const WRONG_SAME_LENGTH = 'f'.repeat(TOKEN.length);
  const TEST_PERSON = {
    sub: 'per-app-test-sub',
    email: 'preview-test-user@example.invalid',
    email_verified: true,
    name: 'Preview test user',
    picture: null,
  };

  let repo: AuthRepository;
  beforeEach(() => {
    env.FDEV_PREVIEW_TEST_TOKEN = TOKEN;
    reply = { status: 200, body: TEST_PERSON };
    repo = createMemoryAuthRepository(); // signInAsPreviewTest ensures the test person's row
    setAuthRepository(repo);
  });
  afterEach(() => setAuthRepository(null));

  const call = (headers: Record<string, string> = { 'X-Fdev-Preview-Test': TOKEN }) =>
    request(app).post('/auth/google/preview-test').set(headers);

  it('signs the test person in: 200 { user }, the session cookie, one broker call with only the app credentials', async () => {
    const res = await call().expect(200);
    expect(res.body).toEqual({
      user: { id: 'u1', email: 'ann@acme.com', name: 'Ann', role: 'owner' }, // what the user step returned
    });
    expect(sessionCookieOf(res)).toMatch(/^session=session-token-1;.*HttpOnly/i);
    expect(res.headers.location).toBeUndefined(); // server to server: no redirect
    expect(tokenCalls).toEqual([
      {
        url: '/api/app-auth/preview-test-sign-in',
        body: { app_id: TEST_APP_ID, app_secret: 'app-secret-value' },
      },
    ]);
    expect(signInWithGoogle).toHaveBeenCalledWith(TEST_PERSON);
  });

  it.each([
    ['no token is configured (a published app)', () => (env.FDEV_PREVIEW_TEST_TOKEN = undefined)],
    ['the token is blank', () => (env.FDEV_PREVIEW_TEST_TOKEN = '   ')],
    ['the token is too short to be one', () => (env.FDEV_PREVIEW_TEST_TOKEN = 'short-token')],
  ])('404 and no broker call when %s, even with a matching header', async (_n, configure) => {
    configure();
    const sent = env.FDEV_PREVIEW_TEST_TOKEN ?? '';
    const res = await call({ 'X-Fdev-Preview-Test': sent || TOKEN }).expect(404);
    expect(tokenCalls).toHaveLength(0);
    expect(sessionCookieOf(res)).toBeUndefined();
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('404 when Google sign-in is off, even with the token and header', async () => {
    env.FDEV_AUTH_URL = undefined;
    await call().expect(404);
    expect(tokenCalls).toHaveLength(0);
  });

  it.each([
    ['no header', {}],
    ['an empty header', { 'X-Fdev-Preview-Test': '' }],
    ['a wrong header of the same length', { 'X-Fdev-Preview-Test': WRONG_SAME_LENGTH }],
    ['a wrong header of another length', { 'X-Fdev-Preview-Test': 'nope' }],
    ['the token as a prefix only', { 'X-Fdev-Preview-Test': TOKEN.slice(0, -1) }],
    ['the token with extra characters', { 'X-Fdev-Preview-Test': `${TOKEN}x` }],
  ])('404 with %s: nothing is called, nothing is set, nothing is revealed', async (_n, headers) => {
    const res = await call(headers).expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(tokenCalls).toHaveLength(0);
    expect(sessionCookieOf(res)).toBeUndefined();
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('is not a guard to look local: loopback, forwarded or not, it needs the header', async () => {
    await request(app).post('/auth/google/preview-test').expect(404); // supertest connects over loopback
    await request(app)
      .post('/auth/google/preview-test')
      .set({ 'X-Forwarded-For': '127.0.0.1', 'X-Forwarded-Host': 'localhost' })
      .expect(404);
    expect(tokenCalls).toHaveLength(0);
  });

  it('accepts a POST only', async () => {
    await request(app)
      .get('/auth/google/preview-test')
      .set('X-Fdev-Preview-Test', TOKEN)
      .expect(404);
    expect(tokenCalls).toHaveLength(0);
  });

  it.each([
    [403, 'preview_only'], // the app is published
    [401, 'invalid_client'],
    [400, 'sign_in_disabled'],
    [403, 'app_blocked'],
    [503, 'temporarily_unavailable'],
  ])('a broker %i %s: 502 carrying that same code, no session (MD-0027)', async (status, error) => {
    reply = { status, body: { error } };
    const res = await call().expect(502);
    expect(res.body.error.code).toBe(error);
    expect(sessionCookieOf(res)).toBeUndefined();
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it.each([
    ['a code that is not on the list', { error: 'invalid_app_secret' }],
    ['a made-up code', { error: 'weird_code' }],
    ['markup', { error: '<script>alert(1)</script>' }],
    ['an error that is not a string', { error: { code: 'preview_only' } }],
    ['no error at all', {}],
    ['a body that is not JSON', 'oops'],
  ])(
    'a broker refusal with %s is the generic 502 sign_in_failed, never echoed',
    async (_n, body) => {
      reply = { status: 403, body };
      const res = await call().expect(502);
      expect(res.body.error.code).toBe('sign_in_failed');
      expect(JSON.stringify(res.body)).not.toContain('script');
      expect(JSON.stringify(res.body)).not.toContain('weird_code');
      expect(sessionCookieOf(res)).toBeUndefined();
    },
  );

  it('the broker being unreachable is sign_in_failed, not temporarily_unavailable (only the broker says that)', async () => {
    env.FDEV_AUTH_URL = 'http://127.0.0.1:1';
    const res = await call().expect(502);
    expect(res.body.error.code).toBe('sign_in_failed');
  });

  it('a user-step failure is the generic 502 sign_in_failed (the broker did not refuse)', async () => {
    signInWithGoogle.mockRejectedValue(new GoogleSignInError('invite_required'));
    const res = await call().expect(502);
    expect(res.body.error.code).toBe('sign_in_failed');
    expect(sessionCookieOf(res)).toBeUndefined();
  });

  it('the token, the app secret and the email are never logged', async () => {
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(logger, level),
    );
    try {
      await call().expect(200);
      reply = { status: 403, body: { error: 'preview_only' } };
      await call().expect(502);
      reply = { status: 200, body: TEST_PERSON };
      signInWithGoogle.mockRejectedValueOnce(new Error('db: duplicate key ann@acme.com'));
      await call().expect(502);
      await call({ 'X-Fdev-Preview-Test': WRONG_SAME_LENGTH }).expect(404);
      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      expect(logged).toContain('preview_only'); // positive control: the broker's code is logged
      for (const secret of [
        TOKEN,
        WRONG_SAME_LENGTH,
        'app-secret-value',
        TEST_PERSON.email,
        'ann@acme.com',
      ]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it('the app secret and the token appear in no URL and no response', async () => {
    const ok = await call().expect(200);
    reply = { status: 403, body: { error: 'preview_only' } };
    const refused = await call().expect(502);
    for (const res of [ok, refused]) {
      const everything = JSON.stringify([res.headers, res.text, res.body]);
      expect(everything).not.toContain('app-secret-value');
      expect(everything).not.toContain(TOKEN);
    }
    for (const c of tokenCalls) {
      expect(c.url).not.toContain('app-secret-value');
      expect(c.url).not.toContain(TOKEN);
      expect(Object.values(c.body)).not.toContain(TOKEN); // the broker never sees the token
    }
  });

  describe('on an invite-only app (D20, lead-b-D-0005)', () => {
    const STRANGER = { sub: 'stranger-sub', email: 'stranger@example.com', email_verified: true };

    beforeEach(async () => {
      // the REAL user step, not the mock: this is what decides who gets in
      const actual = await vi.importActual<typeof import('../../services/auth/googleLink')>(
        '../../services/auth/googleLink',
      );
      signInWithGoogle.mockImplementation(actual.signInWithGoogle);
      await repo.setSetting('signInAccess', 'invite_only');
    });

    it('the test person gets in: 200, a staff user, and a passwordless row', async () => {
      const res = await call().expect(200);
      expect(res.body.user).toMatchObject({ email: TEST_PERSON.email, role: 'staff' });
      expect(sessionCookieOf(res)).toMatch(/^session=/);
      expect(await repo.findUserByEmail(TEST_PERSON.email)).toMatchObject({
        role: 'staff',
        passwordHash: null,
      });
    });

    it('a second call reuses the row: 200 again, the same user, no 409', async () => {
      const first = await call().expect(200);
      const second = await call().expect(200);
      expect(second.body.user.id).toBe(first.body.user.id);
      expect((await repo.findUserByEmail(TEST_PERSON.email))?.id).toBe(first.body.user.id);
    });

    it('also works on an app that is open to anyone', async () => {
      await repo.setSetting('signInAccess', 'anyone');
      const res = await call().expect(200);
      expect(res.body.user.email).toBe(TEST_PERSON.email);
    });

    it('only the test person: a stranger signing in with Google is still refused, and gets no row', async () => {
      await call().expect(200);
      reply = { status: 200, body: STRANGER };
      const { cookie, state } = await start();
      const res = await callback(cookie, { code: 'c', state }).expect(302);
      expect(res.headers.location).toBe('/login?google_error=invite_required');
      expect(sessionCookieOf(res)).toBeUndefined();
      expect(await repo.findUserByEmail(STRANGER.email)).toBeNull();
    });

    it('only the test person: password registration of anyone else is still refused', async () => {
      await call().expect(200);
      const res = await request(app)
        .post('/api/auth/register')
        .send({ email: 'stranger@example.com', password: 'correct-horse-1' })
        .expect(403);
      expect(res.body.error.code).toBe('INVITE_REQUIRED');
      expect(await repo.findUserByEmail('stranger@example.com')).toBeNull();
    });

    it('a database failure adding the row is a 502 sign_in_failed, no session, and the email is not logged', async () => {
      vi.spyOn(repo, 'createUser').mockRejectedValue(new Error(`db down for ${TEST_PERSON.email}`));
      const spies = (['info', 'warn', 'error'] as const).map((level) => vi.spyOn(logger, level));
      try {
        const res = await call().expect(502);
        expect(res.body.error.code).toBe('sign_in_failed');
        expect(sessionCookieOf(res)).toBeUndefined();
        const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
        expect(logged).toContain('Error'); // positive control: the error NAME is logged
        expect(logged).not.toContain(TEST_PERSON.email);
        expect(logged).not.toContain('db down');
      } finally {
        spies.forEach((spy) => spy.mockRestore());
      }
    });
  });
});
