import { Writable } from 'node:stream';

import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The founding.dev numbers door (@founding-dev/app-mcp), Postgres path.
 *
 * No database: the package only needs an object with $transaction / $queryRaw,
 * so a minimal prisma stub stands in. The logger is replaced by a pino that
 * writes into `lines`, so we can read exactly what pino-http would have logged.
 */
const lines: string[] = [];
vi.mock('../logger', () => ({
  logger: pino(
    { level: 'info' },
    new Writable({ write: (c, _e, cb) => (lines.push(String(c)), cb()) }),
  ),
}));

import { createApp } from '../app';

const TOKEN = 'a'.repeat(32) + 'DOORTOKEN';
const prismaStub = {
  $transaction: async () => {
    throw new Error('no database in this test');
  },
  $queryRaw: async () => [],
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
    expect(res.headers['fdev-engine']).toBe('1.0.0');
    expect(res.body.result.tools.map((t: { name: string }) => t.name)).toEqual(['fdev_metrics']);
  });

  it('never logs the bearer: the door runs before the logger', async () => {
    const app = createApp({ prisma: prismaStub });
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
