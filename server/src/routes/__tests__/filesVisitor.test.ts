/**
 * filesVisitor.test.ts — in an app with no sign-in, a file belongs to the
 * browser that uploaded it.
 *
 * The real routes and guards on all three stores (see signInModes.test.ts for
 * the two database URLs; pass --no-file-parallelism with them). A supertest
 * agent keeps cookies, so one agent is one browser.
 */

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { testAccess } from '../../test/access';
import type { AuthRepository } from '../../repositories/authRepository';
import type { FileRepository } from '../../repositories/fileRepository';

const pgUrl = vi.hoisted(() => {
  process.env.AUTH_RATE_LIMIT = '100000';
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});

/** Makes the key generator fail, as an exhausted random source would. */
const random = vi.hoisted(() => ({ broken: false }));
vi.mock('../../services/auth/password', async (original) => {
  const real = await original<typeof import('../../services/auth/password')>();
  return {
    ...real,
    newSessionToken: () => {
      if (random.broken) throw new Error('no randomness');
      return real.newSessionToken();
    },
  };
});

const { createApp } = await import('../../app');
const { asyncHandler } = await import('../../middleware/async-handler');
const { errorMiddleware } = await import('../../middleware/error');
const { appFiles, ownerScope } = await import('../../middleware/scope');
const auth = await import('../../repositories/authRepository');
const files = await import('../../repositories/fileRepository');
const { LocalDiskDriver, setStorage } = await import('../../services/storage');
const { stores } = await import('../../test/stores');

const app = createApp();
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HTTPS = { 'X-Forwarded-Proto': 'https' };

type Browser = ReturnType<typeof request.agent>;
const browser = (): Browser => request.agent(app);

const attach = (test: request.Test, body: string) =>
  test.attach('file', Buffer.from(body), { filename: `${body}.txt`, contentType: 'text/plain' });
const upload = async (who: Browser, body: string) => {
  const res = await attach(who.post('/api/files'), body).expect(201);
  return res.body.id as string;
};
const names = async (test: request.Test): Promise<string[]> =>
  (await test.expect(200)).body.items.map((f: { filename: string }) => f.filename).sort();
const listed = (who: Browser) => names(who.get('/api/files'));
const cookiesOf = (res: request.Response): string[] =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []);
/** `name=value` of the one cookie a response set. */
const cookieOf = (res: request.Response): string => {
  const set = cookiesOf(res);
  expect(set).toHaveLength(1);
  return set[0]!.split(';')[0]!;
};
/** Everything after `name=value`, without the lifetime. */
const attributes = (cookie: string) =>
  cookie
    .split('; ')
    .slice(1)
    .filter((a) => !/^(Max-Age|Expires)=/.test(a))
    .sort();

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'files-visitor-'));
  setStorage(new LocalDiskDriver(dir));
});
afterAll(async () => {
  setStorage(null);
  testAccess.mode = 'server';
  await rm(dir, { recursive: true, force: true });
});

for (const store of stores(pgUrl)) {
  describe.skipIf(store.skip)(`a file belongs to its browser (${store.name})`, () => {
    let repo: { auth: AuthRepository; files: FileRepository };

    beforeAll(async () => {
      await store.open();
    });
    beforeEach(async () => {
      testAccess.mode = 'none';
      testAccess.downloads = 'signed-in';
      random.broken = false;
      repo = await store.open();
      auth.setAuthRepository(repo.auth);
      files.setFileRepository(repo.files);
    });
    afterAll(async () => {
      auth.setAuthRepository(null);
      files.setFileRepository(null);
      await store.close();
    });

    /** Every stored row, as the app's own code sees it. */
    const rows = async () => (await repo.files.list(appFiles, { limit: 100 })).items;

    it("a second browser cannot list, inspect or delete the first one's file", async () => {
      const a = browser();
      const b = browser();
      const id = await upload(a, 'private');
      await upload(b, 'other');

      expect(await listed(a)).toEqual(['private.txt']);
      expect(await listed(b)).toEqual(['other.txt']);
      expect((await b.get('/api/files')).body.total).toBe(1);
      const meta = await b.get(`/api/files/${id}/meta`).expect(404);
      expect(meta.body).toEqual({
        error: { code: 'FILE_NOT_FOUND', message: `No file with id "${id}".` },
      });
      await b.delete(`/api/files/${id}`).expect(404);
      await a.get(`/api/files/${id}/meta`).expect(200);

      // The address opens it, and no shared cache may keep it.
      const got = await b.get(`/api/files/${id}`).expect(200);
      expect(got.text).toBe('private');
      expect(got.headers['cache-control']).toBe('private');
      await a.delete(`/api/files/${id}`).expect(204);
    });

    it('a file id is random: a neighbour id finds nothing', async () => {
      const a = browser();
      const ids = [await upload(a, 'one'), await upload(a, 'two'), await upload(a, 'three')];
      for (const id of ids) expect(id).toMatch(UUID_V4);
      const last = ids[0]!.slice(-1);
      const neighbour = ids[0]!.slice(0, -1) + (last === '0' ? '1' : '0');
      await browser().get(`/api/files/${neighbour}`).expect(404);
      await browser().get(`/api/files/${neighbour}/meta`).expect(404);
    });

    it('three first uploads together keep all three; cleared cookies list nothing', async () => {
      const a = browser();
      const sent = await Promise.all(
        ['one', 'two', 'three'].map((n) => attach(a.post('/api/files'), n).expect(201)),
      );
      const keys = sent.map(cookieOf);
      expect(new Set(keys.map((k) => k.split('=')[0])).size).toBe(3);
      expect(await listed(a)).toEqual(['one.txt', 'three.txt', 'two.txt']);
      // A browser that already holds a key gets no new one.
      expect(cookiesOf(await attach(a.post('/api/files'), 'four').expect(201))).toEqual([]);

      const cleared = browser();
      expect(await listed(cleared)).toEqual([]);
      await cleared.get(`/api/files/${sent[0]!.body.id}`).expect(200);
    });

    it('reading never sets a cookie', async () => {
      const id = await upload(browser(), 'x');
      for (const test of [
        request(app).get('/api/files'),
        request(app).get(`/api/files/${id}`),
        request(app).get(`/api/files/${id}/meta`),
        request(app).delete(`/api/files/${id}`),
      ]) {
        expect(cookiesOf(await test)).toEqual([]);
      }
    });

    it.each([
      ['http', {}, /^fv_[a-z]{8}=[\w-]{43}$/],
      ['https', HTTPS, /^__Host-fv_[a-z]{8}=[\w-]{43}$/],
    ] as const)(
      'over %s the key cookie is set like the session cookie',
      async (_, headers, name) => {
        const up = await attach(request(app).post('/api/files').set(headers), 'x').expect(201);
        expect(cookieOf(up)).toMatch(name);
        expect(cookiesOf(up)[0]).toContain('Max-Age=31536000');

        testAccess.mode = 'server';
        const signedUp = await request(app)
          .post('/api/auth/register')
          .set(headers)
          .send({ email: 'owner@acme.com', password: 'password123' })
          .expect(201);
        expect(attributes(cookiesOf(up)[0]!)).toEqual(attributes(cookiesOf(signedUp)[0]!));
      },
    );

    it('the database holds a hash of the key, never the key', async () => {
      const up = await attach(request(app).post('/api/files'), 'x').expect(201);
      const key = cookieOf(up).split('=')[1]!;
      const [row] = await rows();
      expect(row!.ownerId).toMatch(/^visitor:[0-9a-f]{64}$/);
      expect(row!.ownerId).not.toContain(key);
    });

    it('over https a plain fv_ cookie is ignored, and an upload gets a __Host- key', async () => {
      const first = await attach(request(app).post('/api/files'), 'http').expect(201);
      const key = cookieOf(first);
      const overHttps = () => request(app).get('/api/files').set(HTTPS).set('Cookie', key);
      expect(await names(overHttps())).toEqual([]);
      const up = await attach(
        request(app).post('/api/files').set(HTTPS).set('Cookie', key),
        'https',
      ).expect(201);
      expect(cookieOf(up)).toMatch(/^__Host-fv_/);
      const both = `${key}; ${cookieOf(up)}`;
      expect(await names(request(app).get('/api/files').set(HTTPS).set('Cookie', both))).toEqual([
        'https.txt',
      ]);
    });

    it('a forged owner, a forged cookie or 60 cookies reach no foreign file', async () => {
      const up = await attach(request(app).post('/api/files'), 'victim').expect(201);
      const key = cookieOf(up).split('=')[1]!;
      const owner = (await rows())[0]!.ownerId!;
      const list = (cookie: string) => names(request(app).get('/api/files').set('Cookie', cookie));

      // Naming the owner, or its stored hash, is not holding its key.
      const forged = await attach(
        request(app)
          .post('/api/files')
          .set('Cookie', `fv_x=${owner}; visitor=${owner}`)
          .field('ownerId', owner),
        'mine',
      ).expect(201);
      expect(cookiesOf(forged)).toEqual([]);
      expect((await rows()).find((f) => f.id === forged.body.id)!.ownerId).not.toBe(owner);
      expect(await list(`fv_x=${owner}`)).toEqual(['mine.txt']);
      expect(await list(`fv_x=${owner.slice('visitor:'.length)}`)).toEqual([]);
      expect(await names(request(app).get(`/api/files?ownerId=${owner}`))).toEqual([]);

      // At most 50 keys are read: the real one counts in place 50, not in place 51.
      const fill = (n: number) => Array.from({ length: n }, (_, i) => `fv_${i}=junk${i}`);
      expect(await list([...fill(49), `fv_real=${key}`].join('; '))).toEqual(['victim.txt']);
      expect(await list([...fill(50), `fv_real=${key}`, ...fill(9)].join('; '))).toEqual([]);
    });

    it('a row with no owner opens by its address and is nobody else to manage', async () => {
      const seeded = await repo.files.create(appFiles, {
        filename: 'seed.txt',
        contentType: 'text/plain',
        size: 0,
        storageKey: 'seed.txt',
      });
      expect(seeded.ownerId).toBeNull();
      const a = browser();
      await upload(a, 'mine');
      expect(await listed(a)).toEqual(['mine.txt']);
      await a.get(`/api/files/${seeded.id}/meta`).expect(404);
      await a.delete(`/api/files/${seeded.id}`).expect(404);
      expect(
        await repo.files.findForDownload({ ownerId: null, visitor: NOBODY }, seeded.id),
      ).not.toBeNull();
    });

    it("the app's own code removes a visitor's file", async () => {
      const id = await upload(browser(), 'x');
      expect(await repo.files.findById(appFiles, id)).not.toBeNull();
      expect((await repo.files.remove(appFiles, id))?.filename).toBe('x.txt');
      expect(await rows()).toEqual([]);
    });

    it('a route without filesAccess fails loudly and writes nothing', async () => {
      const bare = express();
      bare.all(
        '/bare',
        asyncHandler(async (req, res) => {
          const scope = ownerScope(req);
          if (req.method === 'POST') {
            await repo.files.create(scope, {
              filename: 'x',
              contentType: 'text/plain',
              size: 1,
              storageKey: 'x',
            });
          } else if (req.method === 'GET') {
            await repo.files.findForDownload(scope, 'no-such-id');
          } else if (req.method === 'PUT') {
            await repo.files.list(scope, { limit: 1 });
          } else {
            await repo.files.remove(scope, 'no-such-id');
          }
          res.json({ reached: true });
        }),
      );
      bare.use(errorMiddleware);
      for (const method of ['post', 'get', 'put', 'delete'] as const) {
        const res = await request(bare)[method]('/bare').expect(500);
        expect(res.body).toEqual({
          error: {
            code: 'FILES_GUARD_MISSING',
            message: 'This route has no files guard: add `filesAccess` to it.',
          },
        });
      }
      expect(await rows()).toEqual([]);
    });

    it('a key that cannot be made is a 500: no row, and the bytes are removed', async () => {
      const before = await readdir(dir);
      random.broken = true;
      await attach(request(app).post('/api/files'), 'x').expect(500);
      expect(await rows()).toEqual([]);
      expect(await readdir(dir)).toEqual(before);
    });

    it('a database that fails is a 500, never "this visitor may"', async () => {
      const a = browser();
      const id = await upload(a, 'x');
      const down = async () => {
        throw new Error('database is down');
      };
      files.setFileRepository({
        ...repo.files,
        list: down,
        findById: down,
        findForDownload: down,
        remove: down,
      });
      await a.get('/api/files').expect(500);
      await a.get(`/api/files/${id}/meta`).expect(500);
      await a.get(`/api/files/${id}`).expect(500);
      await a.delete(`/api/files/${id}`).expect(500);
    });

    it('a user the app signed in itself owns their files, not the browser', async () => {
      const file = await repo.files.create(
        { ownerId: 'user-a', visitor: NOBODY },
        { filename: 'u', contentType: 'text/plain', size: 1, storageKey: 'u' },
      );
      expect(file.ownerId).toBe('user-a');
      expect(
        await repo.files.findForDownload({ ownerId: null, visitor: NOBODY }, file.id),
      ).toBeNull();
    });
  });
}

/** A browser with no key, at the repository. */
const NOBODY = {
  ids: [] as string[],
  mint: (): string => {
    throw new Error('this test creates no visitor file');
  },
};
