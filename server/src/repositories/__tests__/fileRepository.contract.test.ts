/**
 * fileRepository.contract.test.ts — one ownership rule on all three stores.
 *
 *   TEST_DATABASE_URL=postgresql://...   TEST_MONGO_URL=mongodb://127.0.0.1:PORT/scratch
 *
 * Without them the Postgres and Mongo cases are skipped (memory always runs).
 * Point them at scratch databases: the File rows in them are deleted.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileRepository } from '../fileRepository';

const pgUrl = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const mongoUrl = process.env.TEST_MONGO_URL;

const repos = await import('../fileRepository');

const A = { ownerId: 'user-a' };
const B = { ownerId: 'user-b' };
const NOBODY = { ownerId: null };

const stores: {
  name: string;
  skip: boolean;
  open: () => Promise<FileRepository>;
  close: () => Promise<void>;
}[] = [
  {
    name: 'memory',
    skip: false,
    open: async () => repos.createMemoryFileRepository(),
    close: async () => {},
  },
  {
    name: 'postgres',
    skip: !pgUrl,
    open: async () => {
      await (await import('../../db/prisma')).prisma.file.deleteMany();
      return repos.createPrismaFileRepository();
    },
    close: async () => (await import('../../db/prisma')).prisma.$disconnect(),
  },
  {
    name: 'mongo',
    skip: !mongoUrl,
    open: async () => {
      const mongoose = (await import('mongoose')).default;
      if (mongoose.connection.readyState !== 1) await mongoose.connect(mongoUrl!);
      await (await import('../../../mongoose/models/File')).File.deleteMany({});
      return repos.createMongooseFileRepository();
    },
    close: async () => (await import('mongoose')).default.disconnect(),
  },
];

for (const store of stores) {
  describe.skipIf(store.skip)(`FileRepository ownership (${store.name})`, () => {
    let repo: FileRepository;
    const make = (scope: { ownerId: string | null }, name: string, size: number) =>
      repo.create(scope, {
        filename: name,
        contentType: 'text/plain',
        size,
        storageKey: name,
      });
    const names = async (scope: { ownerId: string | null }) =>
      (await repo.list(scope, { limit: 50 })).items.map((f) => f.filename).sort();

    beforeAll(async () => {
      await store.open();
    });
    beforeEach(async () => {
      repo = await store.open();
    });
    afterAll(() => store.close());

    it('records the uploader', async () => {
      expect((await make(A, 'a', 1)).ownerId).toBe('user-a');
      expect((await make(NOBODY, 'n', 1)).ownerId).toBeNull();
    });

    it('a signed-in user lists only their own files, with their own total', async () => {
      await make(A, 'a1', 1);
      await make(B, 'b1', 1);
      await make(NOBODY, 'n1', 1);
      await make(A, 'a2', 1);
      expect(await names(A)).toEqual(['a1', 'a2']);
      expect((await repo.list(A, { limit: 1 })).total).toBe(2);
      expect(await names(B)).toEqual(['b1']);
    });

    it('pages through only your own files', async () => {
      for (const n of ['a1', 'a2', 'a3']) {
        await make(A, n, 1);
        await make(B, `b-${n}`, 1);
      }
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await repo.list(A, { limit: 2, cursor });
        seen.push(...page.items.map((f) => f.filename));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen.sort()).toEqual(['a1', 'a2', 'a3']);
    });

    it("another user's or an ownerless file does not exist: no read, no delete", async () => {
      const a = await make(A, 'a', 1);
      const orphan = await make(NOBODY, 'n', 1);
      expect(await repo.findById(B, a.id)).toBeNull();
      expect(await repo.remove(B, a.id)).toBeNull();
      expect(await repo.findById(A, orphan.id)).toBeNull();
      expect(await repo.remove(A, orphan.id)).toBeNull();
      expect((await repo.findById(A, a.id))?.filename).toBe('a');
      expect((await repo.remove(A, a.id))?.filename).toBe('a');
      expect(await repo.findById(A, a.id)).toBeNull();
    });

    it('with no user on the request every file is open', async () => {
      const a = await make(A, 'a', 1);
      await make(NOBODY, 'n', 1);
      expect(await names(NOBODY)).toEqual(['a', 'n']);
      expect((await repo.findById(NOBODY, a.id))?.filename).toBe('a');
      expect((await repo.remove(NOBODY, a.id))?.filename).toBe('a');
    });

    it('totalBytes counts every owner, and 0 when empty', async () => {
      expect(await repo.totalBytes()).toBe(0);
      await make(A, 'a', 5);
      await make(B, 'b', 7);
      await make(NOBODY, 'n', 11);
      expect(await repo.totalBytes()).toBe(23);
    });
  });
}
