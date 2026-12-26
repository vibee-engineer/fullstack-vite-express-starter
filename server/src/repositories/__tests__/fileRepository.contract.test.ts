/**
 * fileRepository.contract.test.ts — one ownership rule on all three stores.
 *
 *   TEST_DATABASE_URL=postgresql://...   TEST_MONGO_URL=mongodb://127.0.0.1:PORT/scratch
 *
 * Without them the Postgres and Mongo cases are skipped (memory always runs).
 * Point them at scratch databases: the File rows in them are deleted.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { testAccess } from '../../test/access';
import type { FileRepository } from '../fileRepository';

const pgUrl = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const mongoUrl = process.env.TEST_MONGO_URL;

const repos = await import('../fileRepository');

const { appFiles } = await import('../../middleware/scope');
type OwnerScope = import('../../middleware/scope').OwnerScope;
const { stores } = await import('../../test/stores');

const A = { ownerId: 'user-a' };
const B = { ownerId: 'user-b' };
/** A request with no user and no file guard: only for the refusals. */
const NOBODY = { ownerId: null };
/** A browser with no user: it holds what `mint` handed it, the id `visitor:<key>`. */
const browser = (key: string): OwnerScope => {
  const ids: string[] = [];
  return {
    ownerId: null,
    visitor: { ids, mint: () => (ids.push(`visitor:${key}`), `visitor:${key}`) },
  };
};

for (const store of stores(pgUrl)) {
  describe.skipIf(store.skip)(`FileRepository ownership (${store.name})`, () => {
    let repo: FileRepository;
    const make = (scope: OwnerScope, name: string, size: number) =>
      repo.create(scope, { filename: name, contentType: 'text/plain', size, storageKey: name });
    const names = async (scope: OwnerScope) =>
      (await repo.list(scope, { limit: 50 })).items.map((f) => f.filename).sort();

    beforeAll(async () => {
      await store.open();
    });
    beforeEach(async () => {
      testAccess.mode = 'server';
      testAccess.downloads = 'signed-in';
      repo = (await store.open()).files;
    });
    afterAll(() => store.close());

    it('records the uploader', async () => {
      expect((await make(A, 'a', 1)).ownerId).toBe('user-a');
      expect((await make(appFiles, 'n', 1)).ownerId).toBeNull();
    });

    it('a signed-in user lists only their own files, with their own total', async () => {
      await make(A, 'a1', 1);
      await make(B, 'b1', 1);
      await make(appFiles, 'n1', 1);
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
      const orphan = await make(appFiles, 'n', 1);
      expect(await repo.findById(B, a.id)).toBeNull();
      expect(await repo.remove(B, a.id)).toBeNull();
      expect(await repo.findById(A, orphan.id)).toBeNull();
      expect(await repo.remove(A, orphan.id)).toBeNull();
      expect((await repo.findById(A, a.id))?.filename).toBe('a');
      expect((await repo.remove(A, a.id))?.filename).toBe('a');
      expect(await repo.findById(A, a.id)).toBeNull();
    });

    it('with no sign-in, a browser lists and removes its own files and opens any visitor file', async () => {
      testAccess.mode = 'none';
      const one = browser('one');
      const two = browser('two');
      const a = await make(A, 'a', 1);
      const n = await make(appFiles, 'n', 1);
      const mine = await make(one, 'mine', 1);
      const theirs = await make(two, 'theirs', 1);
      expect(mine.ownerId).toBe('visitor:one');
      for (const downloads of ['signed-in', 'anyone'] as const) {
        testAccess.downloads = downloads;
        expect(await names(one)).toEqual(['mine']);
        expect((await repo.list(one, { limit: 50 })).total).toBe(1);
        for (const id of [a.id, n.id, theirs.id]) {
          expect(await repo.findById(one, id)).toBeNull();
          expect(await repo.remove(one, id)).toBeNull();
        }
        expect(await repo.findForDownload(one, a.id)).toBeNull();
        expect((await repo.findForDownload(one, n.id))?.filename).toBe('n');
        expect((await repo.findForDownload(one, theirs.id))?.filename).toBe('theirs');
      }
      expect((await repo.remove(one, mine.id))?.filename).toBe('mine');
      expect((await repo.remove(appFiles, theirs.id))?.filename).toBe('theirs');
    });

    it('lists newest first and pages without skipping, whatever the ids are', async () => {
      for (const n of ['1', '2', '3', '4', '5']) {
        await make(A, n, 1);
        await new Promise((done) => setTimeout(done, 5));
      }
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await repo.list(A, { limit: 2, cursor });
        seen.push(...page.items.map((f) => f.filename));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual(['5', '4', '3', '2', '1']);
    });

    it.each(['server', 'demo'] as const)(
      "with sign-in ('%s'), no user is refused, even by an empty store",
      async (mode) => {
        testAccess.mode = mode;
        const refused = { status: 401, code: 'UNAUTHENTICATED' };
        const bad = 'not-an-id';
        await expect(repo.list(NOBODY, { limit: 50 })).rejects.toMatchObject(refused);
        await expect(repo.findById(NOBODY, bad)).rejects.toMatchObject(refused);
        await expect(repo.findForDownload(NOBODY, bad)).rejects.toMatchObject(refused);
        await expect(repo.remove(NOBODY, bad)).rejects.toMatchObject(refused);
        await expect(
          repo.create(NOBODY, {
            filename: 'x',
            contentType: 'text/plain',
            size: 1,
            storageKey: 'x',
          }),
        ).rejects.toMatchObject(refused);
        expect(await repo.totalBytes()).toBe(0);
      },
    );

    it('public downloads open the download read, and nothing else', async () => {
      const a = await make(A, 'a', 1);
      expect(await repo.findForDownload(B, a.id)).toBeNull();
      testAccess.downloads = 'anyone';
      expect((await repo.findForDownload(NOBODY, a.id))?.filename).toBe('a');
      expect((await repo.findForDownload(B, a.id))?.filename).toBe('a');
      expect(await repo.findById(B, a.id)).toBeNull();
      expect(await repo.remove(B, a.id)).toBeNull();
      await expect(repo.findById(NOBODY, a.id)).rejects.toMatchObject({ status: 401 });
    });

    it('totalBytes counts every owner, and 0 when empty', async () => {
      expect(await repo.totalBytes()).toBe(0);
      await make(A, 'a', 5);
      await make(B, 'b', 7);
      await make(appFiles, 'n', 11);
      expect(await repo.totalBytes()).toBe(23);
    });
  });
}
