/**
 * filesNoSignIn.test.ts — /api/files in an app with no sign-in (AUTH_MODE 'none').
 *
 * The real guards run. A visitor uploads, lists, reads and deletes the files of
 * their own browser (one agent keeps its cookies). filesVisitor.test.ts covers
 * a second browser.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../app';
import { createMemoryFileRepository, setFileRepository } from '../../repositories/fileRepository';
import { LocalDiskDriver, setStorage } from '../../services/storage';
import { testAccess } from '../../test/access';
import { browser } from '../../test/browser';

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
    const visitor = browser(app);
    const up = await visitor
      .post('/api/files')
      .attach('file', Buffer.from('recipe'), { filename: 'r.txt', contentType: 'text/plain' })
      .expect(201);
    const list = await visitor.get('/api/files').expect(200);
    expect(list.body.total).toBe(1);
    await visitor.get(`/api/files/${up.body.id}/meta`).expect(200);
    const got = await visitor.get(`/api/files/${up.body.id}`).expect(200);
    expect(got.text).toBe('recipe');
    await visitor.delete(`/api/files/${up.body.id}`).expect(204);
  });
});
