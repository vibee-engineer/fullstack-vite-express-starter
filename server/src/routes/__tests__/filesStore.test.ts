/**
 * filesStore.test.ts — what the file routes do when the store says no. A delete
 * that failed must not answer 204, and nothing may be left behind or come back.
 */

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { FoundingDriver } from '@founding-dev/app-files';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../app';
import { createMemoryAuthRepository, setAuthRepository } from '../../repositories/authRepository';
import { createMemoryFileRepository, setFileRepository } from '../../repositories/fileRepository';
import { LocalDiskDriver, setStorage } from '../../services/storage';
import { signedInAgent } from './signedInAgent';

const app = createApp();
let dir: string;
let agent: Awaited<ReturnType<typeof signedInAgent>>;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'files-store-'));
  setAuthRepository(createMemoryAuthRepository());
  setFileRepository(createMemoryFileRepository());
  agent = await signedInAgent(app);
});

afterEach(async () => {
  setAuthRepository(null);
  setFileRepository(null);
  setStorage(null);
  await rm(dir, { recursive: true, force: true });
});

const unavailable = () =>
  Object.assign(new Error('File storage is not working right now.'), {
    status: 503,
    code: 'files.unavailable',
  });

const filesOnDisk = async () =>
  (await readdir(dir, { withFileTypes: true, recursive: true })).filter((e) => e.isFile());

describe('when the store says no', () => {
  it('a failed delete answers the store error and keeps the file; trying again works', async () => {
    const disk = new LocalDiskDriver(dir);
    setStorage(disk);
    const up = await agent.post('/api/files').attach('file', Buffer.from('A'), 'a.txt').expect(201);

    const real = disk.delete.bind(disk);
    disk.delete = async () => {
      throw unavailable();
    };
    const refused = await agent.delete(up.body.url).expect(503);
    expect(refused.body.error.code).toBe('files.unavailable');
    expect((await agent.get('/api/files').expect(200)).body.total).toBe(1);
    await agent.get(up.body.url).expect(200);

    disk.delete = real;
    await agent.delete(up.body.url).expect(204);
    expect((await agent.get('/api/files').expect(200)).body.total).toBe(0);
    expect(await filesOnDisk()).toEqual([]);
    await agent.delete(up.body.url).expect(404);
  });

  it('a save that fails after storing the bytes leaves no file behind', async () => {
    const disk = new LocalDiskDriver(dir);
    const real = disk.save.bind(disk);
    disk.save = async (...args) => {
      await real(...args);
      throw unavailable(); // stored, but the answer got lost
    };
    setStorage(disk);
    await agent.post('/api/files').attach('file', Buffer.from('A'), 'a.txt').expect(503);
    expect(await filesOnDisk()).toEqual([]);
    expect((await agent.get('/api/files').expect(200)).body.total).toBe(0);
  });

  it('a visitor who leaves mid-download closes the stream from the store', async () => {
    const disk = new LocalDiskDriver(dir);
    const source = new Readable({ read() {} });
    disk.getStream = async () => source;
    setStorage(disk);
    const up = await agent.post('/api/files').attach('file', Buffer.from('A'), 'a.txt').expect(201);
    const closed = new Promise((resolve) => source.once('close', resolve));
    const download = agent.get(up.body.url).buffer(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    download.parse((res: any) => {
      res.once('data', () => download.abort());
    });
    download.end(() => {});
    source.push('A');
    await closed;
    expect(source.destroyed).toBe(true);
  });

  it('a file deleted through the Founding.dev driver does not come back at the next start', async () => {
    const { startFake } = await import('@founding-dev/app-files/fake');
    const fake = await startFake();
    try {
      const driver = () => new FoundingDriver({ env: fake.env, localDir: dir, log() {} });
      // A file from before the app had a key: on disk, with its row, not yet copied.
      setStorage(new LocalDiskDriver(dir));
      const up = await agent
        .post('/api/files')
        .attach('file', Buffer.from('A'), 'a.txt')
        .expect(201);
      setStorage(driver());

      fake.plan(/DELETE/, { status: 500, body: { code: 'files.unknown', retry: 'never' } });
      await agent.delete(up.body.url).expect(503);
      await driver().copyLocalUploads(); // still listed, so it is copied
      expect(fake.files.size).toBe(1);

      await agent.delete(up.body.url).expect(204);
      await driver().copyLocalUploads();
      expect(fake.files.size).toBe(0);
      expect((await agent.get('/api/files').expect(200)).body.total).toBe(0);
    } finally {
      await fake.close();
    }
  });
});
