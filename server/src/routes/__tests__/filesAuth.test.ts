/**
 * filesAuth.test.ts — /api/files needs a signed-in user.
 *
 * Before this, anyone who knew the app's address could list, download, upload
 * and delete every file. Each route is hit WITHOUT a session and must answer
 * 401 UNAUTHENTICATED, and must not touch the repository or the storage.
 */

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../app';
import { createMemoryAuthRepository, setAuthRepository } from '../../repositories/authRepository';
import { createMemoryFileRepository, setFileRepository } from '../../repositories/fileRepository';
import { LocalDiskDriver, setStorage } from '../../services/storage';
import { signedInAgent } from './signedInAgent';

const app = createApp();
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'files-auth-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  setAuthRepository(createMemoryAuthRepository());
  setFileRepository(createMemoryFileRepository());
  setStorage(new LocalDiskDriver(dir));
});
afterEach(() => {
  setAuthRepository(null);
  setFileRepository(null);
  setStorage(null);
});

const expectUnauthenticated = (res: request.Response) => {
  expect(res.status).toBe(401);
  expect(res.body.error.code).toBe('UNAUTHENTICATED');
};

describe('/api/files without a session', () => {
  it('refuses the list', async () => {
    expectUnauthenticated(await request(app).get('/api/files'));
  });

  it('refuses an upload and writes nothing', async () => {
    const res = await request(app).post('/api/files').attach('file', Buffer.from('x'), 'a.txt');
    expectUnauthenticated(res);
    expect(await readdir(dir)).toEqual([]);
  });

  it('refuses a download, a meta read and a delete of a file that exists', async () => {
    const a = await signedInAgent(app);
    const up = await a
      .post('/api/files')
      .attach('file', Buffer.from('secret'), 'secret.txt')
      .expect(201);
    expectUnauthenticated(await request(app).get(`/api/files/${up.body.id}`));
    expectUnauthenticated(await request(app).get(`/api/files/${up.body.id}/meta`));
    expectUnauthenticated(await request(app).delete(`/api/files/${up.body.id}`));
    // The anonymous delete removed nothing.
    await a.get(`/api/files/${up.body.id}`).expect(200);
  });

  it('serves the same routes once signed in', async () => {
    const a = await signedInAgent(app);
    await a.get('/api/files').expect(200);
  });
});
