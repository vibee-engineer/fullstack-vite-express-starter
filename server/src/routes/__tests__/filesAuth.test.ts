/**
 * filesAuth.test.ts — /api/files needs a signed-in user, and each user sees
 * only their own files. The tests run with the sign-in setting on (the test
 * setup sets it); an app with no sign-in is signInModes.test.ts.
 *
 * Before this, anyone who knew the app's address could list, download, upload
 * and delete every file. Each route is hit WITHOUT a session and must answer
 * 401 UNAUTHENTICATED, and must not touch the repository or the storage.
 */

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../app';
import { createMemoryAuthRepository, setAuthRepository } from '../../repositories/authRepository';
import {
  createMemoryFileRepository,
  setFileRepository,
  type FileRepository,
} from '../../repositories/fileRepository';
import { LocalDiskDriver, setStorage } from '../../services/storage';
import { testAccess } from '../../test/access';
import { signedInAgent } from './signedInAgent';

const app = createApp();
let dir: string;
let files: FileRepository;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'files-auth-'));
  files = createMemoryFileRepository();
  setAuthRepository(createMemoryAuthRepository());
  setFileRepository(files);
  setStorage(new LocalDiskDriver(dir));
});
afterEach(async () => {
  testAccess.mode = 'server';
  setAuthRepository(null);
  setFileRepository(null);
  setStorage(null);
  await rm(dir, { recursive: true, force: true });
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

describe('/api/files between two signed-in users', () => {
  async function twoUsers() {
    const a = await signedInAgent(app, 'a@example.com');
    const b = await signedInAgent(app, 'b@example.com');
    const up = await a
      .post('/api/files')
      .attach('file', Buffer.from('a-secret'), 'a.txt')
      .expect(201);
    return { a, b, id: up.body.id as string };
  }

  const expectNotFound = (res: request.Response) => {
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('FILE_NOT_FOUND');
  };

  it('lists only your own files', async () => {
    const { a, b, id } = await twoUsers();
    const mine = await a.get('/api/files').expect(200);
    expect(mine.body.items.map((f: { id: string }) => f.id)).toEqual([id]);
    const theirs = await b.get('/api/files').expect(200);
    expect(theirs.body).toEqual({ items: [], total: 0, nextCursor: null });
  });

  it("404s another user's file on download, meta and delete, and keeps it", async () => {
    const { a, b, id } = await twoUsers();
    expectNotFound(await b.get(`/api/files/${id}`));
    expectNotFound(await b.get(`/api/files/${id}/meta`));
    expectNotFound(await b.delete(`/api/files/${id}`));
    expect(await readdir(dir)).toHaveLength(1);
    await a.get(`/api/files/${id}`).expect(200);
    await a.delete(`/api/files/${id}`).expect(204);
    expect(await readdir(dir)).toEqual([]);
  });

  it('hides a file with no owner from a signed-in user', async () => {
    // A file from the time the app had no sign-in: only that app can write one.
    testAccess.mode = 'none';
    const orphan = await files.create(
      { ownerId: null },
      { filename: 'old.txt', contentType: 'text/plain', size: 3, storageKey: 'old.txt' },
    );
    testAccess.mode = 'server';
    const a = await signedInAgent(app);
    expect((await a.get('/api/files').expect(200)).body.items).toEqual([]);
    expectNotFound(await a.get(`/api/files/${orphan.id}`));
    expectNotFound(await a.get(`/api/files/${orphan.id}/meta`));
    expectNotFound(await a.delete(`/api/files/${orphan.id}`));
    testAccess.mode = 'none';
    expect(await files.findById({ ownerId: null }, orphan.id)).not.toBeNull();
  });
});
