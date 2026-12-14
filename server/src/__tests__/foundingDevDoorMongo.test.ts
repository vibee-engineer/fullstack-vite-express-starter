import { createRequire } from 'node:module';

import mongoose from 'mongoose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../app';

/**
 * A Mongo app (index.ts passes `mongoose: mongoose.connection`) mounts the
 * numbers door. No database: tools/list never reaches Mongo, so the unconnected
 * connection stands in. Own file: the module cache is per test file.
 */
const TOKEN = 'b'.repeat(40);

describe('numbers door on the Mongo path', () => {
  it('mounts and answers tools/list with the token', async () => {
    process.env.FDEV_METRICS_TOKEN = TOKEN;
    try {
      const app = createApp({ mongoose: mongoose.connection });
      const res = await request(app)
        .post('/api/fdev/mcp')
        .set('Authorization', `Bearer ${TOKEN}`)
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(res.status).toBe(200);
      expect(res.body.result.tools.map((t: { name: string }) => t.name)).toContain('fdev_metrics');
      const loaded = Object.keys(createRequire(import.meta.url).cache).filter((k) =>
        k.includes('@founding-dev/app-mcp'),
      );
      expect(loaded).not.toEqual([]);
    } finally {
      delete process.env.FDEV_METRICS_TOKEN;
    }
  });

  it('mounts nothing without the token, and nothing without a handle', async () => {
    const withHandle = await request(createApp({ mongoose: mongoose.connection }))
      .post('/api/fdev/mcp')
      .send({});
    expect(withHandle.status).toBe(404);
    process.env.FDEV_METRICS_TOKEN = TOKEN;
    try {
      const none = await request(createApp()).post('/api/fdev/mcp').send({});
      expect(none.status).toBe(404);
    } finally {
      delete process.env.FDEV_METRICS_TOKEN;
    }
  });
});
