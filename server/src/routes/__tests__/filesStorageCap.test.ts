/**
 * filesStorageCap.test.ts — the cap on all uploads together.
 *
 * The cap is read from env, so it is set BEFORE the app is imported (hence the
 * dynamic imports). The repository is called directly: the cap is the same with
 * or without sign-in, so no session is needed.
 */

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Must run before env.ts is imported by the app graph below.
process.env.MAX_TOTAL_UPLOAD_BYTES = '100';

const { createMemoryFileRepository, setFileRepository } =
  await import('../../repositories/fileRepository');
const { setStorage, LocalDiskDriver } = await import('../../services/storage');
const { createApp } = await import('../../app');
const { createMemoryAuthRepository, setAuthRepository } =
  await import('../../repositories/authRepository');
const { signedInAgent } = await import('./signedInAgent');
const { withStorageRoom } = await import('../../services/storage/quota');

const app = createApp();
let dir: string;
let agent: Awaited<ReturnType<typeof signedInAgent>>;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'files-cap-'));
  setAuthRepository(createMemoryAuthRepository());
  setFileRepository(createMemoryFileRepository());
  setStorage(new LocalDiskDriver(dir));
  agent = await signedInAgent(app);
});
afterEach(async () => {
  setAuthRepository(null);
  setFileRepository(null);
  setStorage(null);
  await rm(dir, { recursive: true, force: true });
});

const upload = (bytes: number) =>
  agent.post('/api/files').attach('file', Buffer.alloc(bytes, 1), 'f.bin');

describe('total upload cap', () => {
  it('fills up to the cap, then 413s STORAGE_FULL and writes nothing', async () => {
    await upload(60).expect(201);
    await upload(40).expect(201);
    const res = await upload(1).expect(413);
    expect(res.body.error.code).toBe('STORAGE_FULL');
    expect(res.body.error.message).toContain('file storage is full');
    expect(await readdir(dir)).toHaveLength(2);
  });

  it('counts every user’s files', async () => {
    await upload(80).expect(201);
    const other = await signedInAgent(app, 'other@example.com');
    await other.post('/api/files').attach('file', Buffer.alloc(30, 1), 'o.bin').expect(413);
  });

  it('lets only one of two parallel uploads that do not both fit', async () => {
    const results = await Promise.all([upload(60), upload(60)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 413]);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('counts an upload that was allowed but has no row yet', async () => {
    let finish!: () => void;
    const slow = withStorageRoom(60, () => new Promise<void>((resolve) => (finish = resolve)));
    await expect(withStorageRoom(60, async () => {})).rejects.toMatchObject({ status: 413 });
    finish();
    await slow;
  });

  it('frees room when a file is deleted', async () => {
    const first = await upload(100).expect(201);
    await upload(10).expect(413);
    await agent.delete(`/api/files/${first.body.id}`).expect(204);
    await upload(10).expect(201);
  });

  it('keeps no bytes reserved after a failed write', async () => {
    setStorage({
      save: async () => {
        throw new Error('disk says no');
      },
    } as unknown as InstanceType<typeof LocalDiskDriver>);
    await upload(90).expect(500);
    setStorage(new LocalDiskDriver(dir));
    await upload(90).expect(201);
  });
});
