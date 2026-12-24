/**
 * filesNoSignIn.test.ts — /api/files in an app with no sign-in.
 *
 * Such an app removes the router's `authRequired` line; here the guard is
 * replaced by a pass-through, which leaves the same request: no user on it.
 * Every visitor can upload, list, read and delete.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../app';
import { createMemoryFileRepository, setFileRepository } from '../../repositories/fileRepository';
import { LocalDiskDriver, setStorage } from '../../services/storage';

vi.mock('../../middleware/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../middleware/auth')>()),
  authRequired: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const app = createApp();
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'files-open-'));
  setFileRepository(createMemoryFileRepository());
  setStorage(new LocalDiskDriver(dir));
});
afterAll(async () => {
  setFileRepository(null);
  setStorage(null);
  await rm(dir, { recursive: true, force: true });
});

describe('/api/files with no sign-in', () => {
  it('a visitor uploads, lists, reads and deletes', async () => {
    const up = await request(app)
      .post('/api/files')
      .attach('file', Buffer.from('recipe'), { filename: 'r.txt', contentType: 'text/plain' })
      .expect(201);
    const list = await request(app).get('/api/files').expect(200);
    expect(list.body.total).toBe(1);
    await request(app).get(`/api/files/${up.body.id}/meta`).expect(200);
    const got = await request(app).get(`/api/files/${up.body.id}`).expect(200);
    expect(got.text).toBe('recipe');
    await request(app).delete(`/api/files/${up.body.id}`).expect(204);
  });
});
