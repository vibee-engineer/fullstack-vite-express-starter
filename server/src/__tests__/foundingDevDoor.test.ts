import { createRequire } from 'node:module';
import { Writable } from 'node:stream';

import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The founding.dev numbers door (@founding-dev/app-mcp), Postgres path.
 *
 * No database: the package only needs an object with $transaction,
 * so a minimal prisma stub stands in
 * (tools/list never reaches the database; the package runs SQL only through $transaction). The logger is replaced by a pino that
 * writes into `lines`, so we can read exactly what pino-http would have logged.
 */
// The one owner of the engine version is the pin in server/package.json.
const enginePin: string = createRequire(import.meta.url)('../../package.json').dependencies[
  '@founding-dev/app-mcp'
];

const lines: string[] = [];
vi.mock('../logger', () => ({
  logger: pino(
    { level: 'info' },
    new Writable({ write: (c, _e, cb) => (lines.push(String(c)), cb()) }),
  ),
}));

import { createApp } from '../app';
import { createMemoryAuthRepository, setAuthRepository } from '../repositories/authRepository';

const TOKEN = 'a'.repeat(32) + 'DOORTOKEN';
const prismaStub = {
  $transaction: async () => {
    throw new Error('no database in this test');
  },
};
const tools = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

beforeEach(() => {
  lines.length = 0;
});
afterEach(() => {
  delete process.env.FDEV_METRICS_TOKEN;
});

describe('numbers door with a token', () => {
  beforeEach(() => {
    process.env.FDEV_METRICS_TOKEN = TOKEN;
  });

  it('answers tools/list 200 with the engine header', async () => {
    const res = await request(createApp({ prisma: prismaStub }))
      .post('/api/fdev/mcp')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send(tools);
    expect(res.status).toBe(200);
    expect(res.headers['fdev-engine']).toBe(enginePin);
    expect(res.body.result.tools.map((t: { name: string }) => t.name)).toEqual(['fdev_metrics']);
  });

  it('never logs the bearer: the door runs before the logger', async () => {
    const app = createApp({ prisma: prismaStub });
    lines.length = 0; // drop the package's own boot notes (now routed to pino); only request lines matter here
    const ok = await request(app)
      .post('/api/fdev/mcp')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send(tools);
    expect(ok.status).toBe(200);
    expect(lines.join('')).not.toContain(TOKEN);
    // Redaction alone would also hide the token, so prove the ORDER: the logger never saw the door request.
    expect(lines).toEqual([]);
  });

  it("redacts authorization and cookie on the app's own routes too", async () => {
    const res = await request(createApp({ prisma: prismaStub }))
      .get('/api/health')
      .set('Authorization', 'Bearer SIGNIN-SECRET-1')
      .set('Cookie', 'sid=COOKIE-SECRET-2');
    expect(res.status).toBe(200);
    const log = lines.join('');
    expect(log).toContain('/api/health'); // positive: the request was logged
    expect(log).not.toContain('SIGNIN-SECRET-1');
    expect(log).not.toContain('COOKIE-SECRET-2');
  });
});

describe('numbers door without a token', () => {
  it("falls to the starter's /api 404 and leaves other routes alone", async () => {
    const app = createApp({ prisma: prismaStub });
    const door = await request(app).post('/api/fdev/mcp').send(tools);
    expect(door.status).toBe(404);
    expect(door.body).toEqual({ error: { message: 'Not found', code: 'NOT_FOUND' } });
    expect(door.headers['fdev-engine']).toBeUndefined();
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
});

describe('session cookie and boot noise', () => {
  beforeEach(() => setAuthRepository(createMemoryAuthRepository()));
  afterEach(() => setAuthRepository(null));

  it('never logs the session cookie value set on register, and keeps authorization/cookie redacted', async () => {
    const res = await request(createApp({ prisma: prismaStub }))
      .post('/api/auth/register')
      .set('Authorization', 'Bearer SIGNIN-SECRET-1')
      .set('Cookie', 'sid=COOKIE-SECRET-2')
      .send({ email: 'boss@example.com', password: 'password123' });
    expect(res.status).toBe(201);
    const set = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    const session = /session=([^;]+)/.exec(set)?.[1];
    expect(session && session.length > 10).toBeTruthy(); // positive: a session cookie was really set
    const log = lines.join('');
    expect(log).toContain('/api/auth/register'); // positive: the response was logged
    expect(log).not.toContain(session as string);
    expect(log).not.toContain('SIGNIN-SECRET-1');
    expect(log).not.toContain('COOKIE-SECRET-2');
  });

  it('a preview boot with no token prints nothing to stderr, the note goes to pino', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      createApp({ prisma: prismaStub });
      expect(err).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      expect(lines.join('')).toContain('not mounted');
    } finally {
      err.mockRestore();
      log.mockRestore();
    }
  });
});
