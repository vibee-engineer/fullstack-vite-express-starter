import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import mongoose from 'mongoose';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../app';
import { connectMongo } from '../db/mongoose';

/**
 * A Mongo app (index.ts passes `mongoose: mongoose.connection`) mounts the
 * numbers door. No database: tools/list never reaches Mongo, so the unconnected
 * connection stands in. Own file: the module cache is per test file.
 */
// connectMongo() refuses to run without a URL; the connect itself is stubbed below.
vi.mock('../env', async (orig) => {
  const real = await orig<typeof import('../env')>();
  return { ...real, env: { ...real.env, MONGO_URL: 'mongodb://stub.invalid/db' } };
});

const TOKEN = 'b'.repeat(40);
const enginePin: string = createRequire(import.meta.url)('../../package.json').dependencies[
  '@founding-dev/app-mcp'
];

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
      expect(res.headers['fdev-engine']).toBe(enginePin);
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

  it('counts every model on the first metrics call after a fresh boot', async () => {
    // Fresh boot: no repository has run, so no model is registered yet. The
    // door reads the registered models once and keeps them, so the boot step
    // (connectMongo) must have registered all of them. Only the network connect
    // is stubbed; the registration is the real one.
    const MODELS = ['User', 'Session', 'AuthToken', 'AuthIdentity', 'AppSetting', 'Task', 'File'];
    expect(Object.keys(mongoose.connection.models)).toEqual([]);
    vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose);
    const connection = await connectMongo();
    expect(connection).toBe(mongoose.connection);
    expect(Object.keys(connection.models).sort()).toEqual([...MODELS].sort());

    const dir = mkdtempSync(path.join(tmpdir(), 'fdev-'));
    const file = path.join(dir, 'fdev.metrics.json');
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        metrics: MODELS.map((model) => ({
          key: `${model.toLowerCase()}_total`,
          kind: 'total',
          model,
          label: `${model} total`,
          definition: `Every ${model} document.`,
        })),
      }),
    );
    process.env.FDEV_METRICS_TOKEN = TOKEN;
    process.env.FDEV_METRICS_FILE = file;
    try {
      const res = await request(createApp({ mongoose: connection }))
        .post('/api/fdev/mcp')
        .set('Authorization', `Bearer ${TOKEN}`)
        .send({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'fdev_metrics',
            arguments: { from: '2026-01-01', to: '2026-01-02' },
          },
        });
      expect(res.status).toBe(200);
      const text = JSON.stringify(res.body.result);
      expect(res.body.result.isError).not.toBe(true);
      for (const model of MODELS) expect(text).toContain(`${model.toLowerCase()}_total`);
      expect(text).not.toMatch(/bad_definition|unknown_model|metadata_unreadable/);
    } finally {
      delete process.env.FDEV_METRICS_TOKEN;
      delete process.env.FDEV_METRICS_FILE;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
