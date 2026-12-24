/**
 * foundingDriver.test.ts — the Founding.dev driver against the package's own
 * stand-in service, and which storage getStorage() picks.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FoundingDriver } from '@founding-dev/app-files';
import { startFake } from '@founding-dev/app-files/fake';

import { env } from '../../../env';
import { errorMiddleware } from '../../../middleware/error';
import { getFileRepository } from '../../../repositories/fileRepository';
import { filesRouter } from '../../../routes/files';
import { getBackupStorage, getStorage, LocalDiskDriver, S3Driver, setStorage } from '..';
import { driverContract } from './driverContract';

vi.mock('../../../middleware/auth', () => ({
  authRequired: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

let fake: Awaited<ReturnType<typeof startFake>>;

beforeAll(async () => {
  fake = await startFake();
});
afterAll(async () => {
  await fake.close();
});
beforeEach(() => {
  fake.files.clear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  env.STORAGE_DRIVER = 'local';
  setStorage(null);
});

const founding = () => new FoundingDriver({ env: fake.env, wait: async () => {}, log: () => {} });

driverContract('FoundingDriver', founding);

function withKey(): void {
  vi.stubEnv('FDEV_FILES_TOKEN', fake.env.FDEV_FILES_TOKEN);
  vi.stubEnv('FDEV_FILES_URL', fake.env.FDEV_FILES_URL);
}

describe('getStorage', () => {
  it('without a key: this disk, as before', () => {
    vi.stubEnv('FDEV_FILES_TOKEN', '');
    expect(getStorage()).toBeInstanceOf(LocalDiskDriver);
  });

  it('with a key: Founding.dev for uploads, never for backups', () => {
    withKey();
    expect(getStorage()).toBeInstanceOf(FoundingDriver);
    expect(getBackupStorage()).toBeInstanceOf(LocalDiskDriver);
  });

  it("keeps the app's own S3 even with a key", () => {
    withKey();
    env.STORAGE_DRIVER = 's3';
    expect(getStorage()).toBeInstanceOf(S3Driver);
    expect(getBackupStorage()).toBeInstanceOf(S3Driver);
  });
});

describe('going back to the older version of the app', () => {
  it('finds every file where its disk storage looks, after the copy', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'rollback-'));
    try {
      await writeFile(path.join(dir, 'old.txt'), 'uploaded before the key');
      const founded = new FoundingDriver({ env: fake.env, localDir: dir, log: () => {} });
      expect(await founded.copyLocalUploads()).toEqual({ copied: 1, failed: 0 });
      expect(await founded.copyLocalUploads()).toEqual({ copied: 0, failed: 0 });
      // The older version of the app has only this driver.
      expect((await new LocalDiskDriver(dir).read('old.txt')).toString()).toBe(
        'uploaded before the key',
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('/api/files while Founding.dev cannot serve', () => {
  const app = express();
  app.use('/api/files', filesRouter);
  app.use(errorMiddleware);
  const down = { status: 503, body: { code: 'files.unavailable', line: 'x', retry: 'never' } };
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'founding-'));
    setStorage(
      new FoundingDriver({ env: fake.env, localDir: dir, wait: async () => {}, log: () => {} }),
    );
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('an upload fails out loud and no file is listed', async () => {
    const before = (await getFileRepository().list({ ownerId: null }, { limit: 100 })).total;
    fake.plan(/^POST .*\/uploads$/, down);
    const res = await request(app).post('/api/files').attach('file', Buffer.from('x'), 'a.txt');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('files.unavailable');
    expect((await getFileRepository().list({ ownerId: null }, { limit: 100 })).total).toBe(before);
  });

  it('a download says try later, not "no longer available"', async () => {
    const saved = await request(app).post('/api/files').attach('file', Buffer.from('x'), 'a.txt');
    expect(saved.status).toBe(201);
    fake.plan(/\/link$/, down);
    setStorage(founding()); // a driver with no remembered link
    const res = await request(app).get(saved.body.url);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('files.unavailable');
  });

  it('a file that is really gone is still a 404, and the person’s name travels', async () => {
    const saved = await request(app)
      .post('/api/files')
      .attach('file', Buffer.from('x'), 'My cv.pdf');
    expect([...fake.files.values()][0]?.name).toBe('My cv.pdf');
    fake.files.clear();
    const res = await request(app).get(saved.body.url);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('FILE_CONTENTS_MISSING');
  });
});
