import { createRequire } from 'node:module';

import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../app';

/**
 * A Mongo app (index.ts passes no prisma) must never load the Postgres-only
 * package, even with the token set. Own file: the module cache is per test
 * file, so the Postgres suite cannot pre-load the package into this one.
 */
describe('numbers door on the Mongo path', () => {
  it('never loads @founding-dev/app-mcp', async () => {
    process.env.FDEV_METRICS_TOKEN = 'b'.repeat(40);
    try {
      const app = createApp();
      const res = await request(app).post('/api/fdev/mcp').send({});
      expect(res.status).toBe(404); // positive: the app booted and answered
      const loaded = Object.keys(createRequire(import.meta.url).cache).filter((k) =>
        k.includes('@founding-dev/app-mcp'),
      );
      expect(loaded).toEqual([]);
    } finally {
      delete process.env.FDEV_METRICS_TOKEN;
    }
  });
});
