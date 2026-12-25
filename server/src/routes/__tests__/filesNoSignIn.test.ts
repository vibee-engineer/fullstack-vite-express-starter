/**
 * filesNoSignIn.test.ts — /api/files in an app with no sign-in (AUTH_MODE 'none').
 *
 * The real guards run. Every visitor can upload, list, read and delete the
 * files that have no owner. signInModes.test.ts covers files that have one.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../app';
import { createMemoryFileRepository, setFileRepository } from '../../repositories/fileRepository';
import { LocalDiskDriver, setStorage } from '../../services/storage';
import { testAccess } from '../../test/access';

const app = createApp();
let dir: string;

beforeAll(async () => {
  testAccess.mode = 'none';
  dir = await mkdtemp(path.join(tmpdir(), 'files-open-'));
  setFileRepository(createMemoryFileRepository());
  setStorage(new LocalDiskDriver(dir));
});
afterAll(async () => {
  testAccess.mode = 'server';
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
