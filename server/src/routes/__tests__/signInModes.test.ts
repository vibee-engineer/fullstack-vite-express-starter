/**
 * signInModes.test.ts — uploaded files follow the app's sign-in setting.
 *
 * The real routes and guards, on all three stores:
 *
 *   TEST_DATABASE_URL=postgresql://...  (schema migrated: `prisma migrate deploy`)
 *   TEST_MONGO_URL=mongodb://127.0.0.1:PORT/scratch
 *
 * Without them those two are skipped. Point them at scratch databases (their
 * rows are deleted) and pass --no-file-parallelism: the contract tests use the
 * same tables.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { RequestHandler } from 'express';
import fc from 'fast-check';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { testAccess } from '../../test/access';
import type { AuthRepository } from '../../repositories/authRepository';
import type { FileRepository } from '../../repositories/fileRepository';

const pgUrl = vi.hoisted(() => {
  // Many sign-ins from one address: the limiters have their own tests.
  process.env.AUTH_RATE_LIMIT = '100000';
  process.env.EMAIL_RATE_LIMIT = '100000';
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const mongoUrl = process.env.TEST_MONGO_URL;

const { createApp } = await import('../../app');
const { env } = await import('../../env');
const { attachUser } = await import('../../middleware/auth');
const auth = await import('../../repositories/authRepository');
const files = await import('../../repositories/fileRepository');
const { setEmailSender } = await import('../../services/email');
const { LocalDiskDriver, setStorage } = await import('../../services/storage');

const app = createApp();
const PASSWORD = 'password123';
const OWNER = 'owner@acme.com' as const;
const OTHER = 'other@acme.com' as const;

interface Store {
  name: string;
  skip: boolean;
  /** Empty the store and hand out its two repositories. */
  open: () => Promise<{ auth: AuthRepository; files: FileRepository }>;
  close: () => Promise<void>;
  /** Fast-check runs: fewer against a real database. */
  runs: number;
}

const stores: Store[] = [
  {
    name: 'memory',
    skip: false,
    runs: 40,
    open: async () => ({
      auth: auth.createMemoryAuthRepository(),
      files: files.createMemoryFileRepository(),
    }),
    close: async () => {},
  },
  {
    name: 'postgres',
    skip: !pgUrl,
    runs: 12,
    open: async () => {
      const { prisma } = await import('../../db/prisma');
      await prisma.file.deleteMany();
      await prisma.session.deleteMany();
      await prisma.authToken.deleteMany();
      await prisma.user.deleteMany();
      return { auth: auth.createPrismaAuthRepository(), files: files.createPrismaFileRepository() };
    },
    close: async () => (await import('../../db/prisma')).prisma.$disconnect(),
  },
  {
    name: 'mongo',
    skip: !mongoUrl,
    runs: 12,
    open: async () => {
      const mongoose = (await import('mongoose')).default;
      if (mongoose.connection.readyState !== 1) await mongoose.connect(mongoUrl!);
      await import('../../../mongoose/models/File');
      await import('../../../mongoose/models/User');
      await import('../../../mongoose/models/Session');
      await import('../../../mongoose/models/AuthToken');
      for (const c of Object.values(mongoose.connection.collections)) await c.deleteMany({});
      return {
        auth: auth.createMongooseAuthRepository(),
        files: files.createMongooseFileRepository(),
      };
    },
    close: async () => (await import('mongoose')).default.disconnect(),
  },
];

type Agent = ReturnType<typeof request.agent>;

const upload = (agent: Agent, body: string) =>
  agent
    .post('/api/files')
    .attach('file', Buffer.from(body), { filename: `${body}.txt`, contentType: 'text/plain' });

const listed = async (agent: Agent): Promise<string[]> =>
  (await agent.get('/api/files').expect(200)).body.items.map((f: { id: string }) => f.id).sort();

/** Status of each call on one file: details, download, delete (delete last). */
const calls = async (agent: Agent, id: string) => ({
  meta: (await agent.get(`/api/files/${id}/meta`)).status,
  download: (await agent.get(`/api/files/${id}`)).status,
  delete: (await agent.delete(`/api/files/${id}`)).status,
});
const ALL_401 = { meta: 401, download: 401, delete: 401 };
const ALL_404 = { meta: 404, download: 404, delete: 404 };
const ALL_OK = { meta: 200, download: 200, delete: 204 };

let dir: string;
let sent: { to: string; text?: string }[];

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'files-modes-'));
  setStorage(new LocalDiskDriver(dir));
  setEmailSender({
    async send(m) {
      sent.push(m as { to: string; text?: string });
      return {};
    },
  });
  env.APP_URL = 'https://app.acme.test';
});
afterAll(async () => {
  setStorage(null);
  setEmailSender(null);
  env.APP_URL = undefined;
  await rm(dir, { recursive: true, force: true });
});

for (const store of stores) {
  describe.skipIf(store.skip)(`sign-in setting and /api/files (${store.name})`, () => {
    let repo: { auth: AuthRepository; files: FileRepository };
    /** The mode each session was made in. */
    let sessionModes: string[];

    const reset = async () => {
      testAccess.mode = 'server';
      testAccess.downloads = 'signed-in';
      env.AUTH_REQUIRE_VERIFIED_EMAIL = undefined;
      sent = [];
      sessionModes = [];
      repo = await store.open();
      const createSession: AuthRepository['createSession'] = repo.auth.createSession;
      auth.setAuthRepository({
        ...repo.auth,
        createSession: (row) => {
          sessionModes.push(testAccess.mode);
          return createSession(row);
        },
      });
      files.setFileRepository(repo.files);
    };

    const signedUp = async (email: string): Promise<Agent> => {
      const agent = request.agent(app);
      await agent.post('/api/auth/register').send({ email, password: PASSWORD }).expect(201);
      return agent;
    };

    /** A file with an owner, a file without one, and three callers. Ends in `server`. */
    const seed = async () => {
      const owner = await signedUp(OWNER);
      const other = await signedUp(OTHER);
      const anon = request.agent(app);
      const owned = (await upload(owner, 'private').expect(201)).body.id as string;
      testAccess.mode = 'none';
      const open = (await upload(anon, 'ownerless').expect(201)).body.id as string;
      testAccess.mode = 'server';
      return { owner, other, anon, owned, open };
    };

    beforeAll(async () => {
      await store.open();
    });
    beforeEach(reset);
    afterAll(async () => {
      auth.setAuthRepository(null);
      files.setFileRepository(null);
      testAccess.mode = 'server';
      testAccess.downloads = 'signed-in';
      await store.close();
    });

    it('built with no sign-in, sign-in added later: a signed-out visitor gets 401 on all five', async () => {
      testAccess.mode = 'none';
      await upload(request.agent(app), 'from-before').expect(201);
      testAccess.mode = 'server';
      const owner = await signedUp(OWNER);
      const id = (await upload(owner, 'private').expect(201)).body.id as string;
      const anon = request.agent(app);
      await anon.get('/api/files').expect(401);
      await upload(anon, 'stranger').expect(401);
      expect(await calls(anon, id)).toEqual(ALL_401);
      expect(await listed(owner)).toEqual([id]);
    });

    for (const mode of ['server', 'demo'] as const) {
      it(`'${mode}': a session is needed, and reaches its own files only`, async () => {
        const { owner, other, anon, owned, open } = await seed();
        testAccess.mode = mode;

        await anon.get('/api/files').expect(401);
        await upload(anon, 'stranger').expect(401);
        expect(await calls(anon, owned)).toEqual(ALL_401);
        expect(await calls(anon, open)).toEqual(ALL_401);

        expect(await listed(other)).toEqual([]);
        expect(await calls(other, owned)).toEqual(ALL_404);
        expect(await calls(other, open)).toEqual(ALL_404);

        expect(await listed(owner)).toEqual([owned]);
        expect(await calls(owner, open)).toEqual(ALL_404);
        const more = (await upload(owner, 'second').expect(201)).body.id as string;
        expect(await listed(owner)).toEqual([more, owned].sort());
        expect(await calls(owner, owned)).toEqual(ALL_OK);
      });

      it(`'${mode}' with public downloads: the download opens, nothing else`, async () => {
        const { other, anon, owned, open } = await seed();
        testAccess.mode = mode;
        testAccess.downloads = 'anyone';

        await anon.get('/api/files').expect(401);
        await upload(anon, 'stranger').expect(401);
        expect(await calls(anon, owned)).toEqual({ meta: 401, download: 200, delete: 401 });
        expect((await anon.get(`/api/files/${open}`)).status).toBe(200);
        expect(await calls(other, owned)).toEqual({ meta: 404, download: 200, delete: 404 });
      });
    }

    for (const downloads of ['signed-in', 'anyone'] as const) {
      it(`'none' (downloads '${downloads}'): ownerless files only, also with a leftover session`, async () => {
        const { owner, anon, owned, open } = await seed();
        testAccess.mode = 'none';
        testAccess.downloads = downloads;

        for (const caller of [anon, owner]) {
          expect(await listed(caller)).toEqual([open]);
          expect(await calls(caller, owned)).toEqual(ALL_404);
          await caller.get('/api/auth/me').expect(401);
        }
        const mine = (await upload(owner, 'leftover').expect(201)).body.id as string;
        expect(await listed(anon)).toEqual([mine, open].sort());
        expect(await calls(anon, open)).toEqual(ALL_OK);

        // Sign-in back on: the owner still has their own file.
        testAccess.mode = 'server';
        testAccess.downloads = 'signed-in';
        expect(await listed(owner)).toEqual([owned]);
      });
    }

    describe("'none' refuses to sign anyone in or up", () => {
      const REFUSED = {
        error: { code: 'SIGN_IN_OFF', message: 'Sign-in is not turned on for this app.' },
      };
      const post = (route: string, body: object) =>
        request(app).post(`/api/auth/${route}`).send(body);
      const expectRefused = async (route: string, body: object) => {
        const res = await post(route, body).expect(403);
        expect(res.body).toEqual(REFUSED);
        expect(res.headers['set-cookie']).toBeUndefined();
      };

      it.each([undefined, '1'])(
        'register writes no user and mails nothing (verified email %s)',
        async (verify) => {
          env.AUTH_REQUIRE_VERIFIED_EMAIL = verify;
          testAccess.mode = 'none';
          await expectRefused('register', { email: OWNER, password: PASSWORD });
          expect(await repo.auth.findUserByEmail(OWNER)).toBeNull();
          expect(sent).toEqual([]);
          expect(sessionModes).toEqual([]);
        },
      );

      it('login answers the same for a right password, a wrong one and no account', async () => {
        await signedUp(OWNER);
        sessionModes = [];
        testAccess.mode = 'none';
        await expectRefused('login', { email: OWNER, password: PASSWORD });
        await expectRefused('login', { email: OWNER, password: 'wrong-password' });
        await expectRefused('login', { email: 'nobody@acme.com', password: PASSWORD });
        expect(sessionModes).toEqual([]);
      });

      it('forgot-password mails nothing and keeps no token', async () => {
        await signedUp(OWNER);
        sent = [];
        testAccess.mode = 'none';
        await expectRefused('forgot-password', { email: OWNER });
        await expectRefused('forgot-password', { email: 'nobody@acme.com' });
        expect(sent).toEqual([]);
        const user = await repo.auth.findUserByEmail(OWNER);
        expect(
          await repo.auth.listAuthTokensSince(user!.id, 'password_reset', new Date(0)),
        ).toEqual([]);
      });

      it('a refused reset leaves the link usable and the password unchanged', async () => {
        await signedUp(OWNER);
        sent = [];
        await post('forgot-password', { email: OWNER }).expect(202);
        const token = decodeURIComponent(/#token=([^\s]+)/.exec(sent[0]?.text ?? '')?.[1] ?? '');
        expect(token).not.toBe('');
        const before = (await repo.auth.findUserByEmail(OWNER))!.passwordHash;

        testAccess.mode = 'none';
        await expectRefused('reset-password', { token, password: 'a-new-password' });
        expect((await repo.auth.findUserByEmail(OWNER))!.passwordHash).toBe(before);

        testAccess.mode = 'server';
        await post('login', { email: OWNER, password: PASSWORD }).expect(200);
        await post('reset-password', { token, password: 'a-new-password' }).expect(200);
      });
    });

    describe('a session row written straight into the table', () => {
      const cookie = 'session=planted-token';
      const plant = async () => {
        const user = await repo.auth.createUser({
          email: OWNER,
          name: null,
          passwordHash: 'x',
          role: 'owner',
        });
        await repo.auth.createSession({
          token: 'planted-token',
          userId: user.id,
          expiresAt: new Date(Date.now() + 60_000),
        });
      };
      const userOn = async () => {
        const req = { headers: { cookie } } as Parameters<RequestHandler>[0];
        await attachUser(req, {} as Parameters<RequestHandler>[1], () => {});
        return req.user?.email;
      };
      const me = () => request(app).get('/api/auth/me').set('Cookie', cookie);

      it("is nobody in 'none'", async () => {
        await plant();
        testAccess.mode = 'none';
        await me().expect(401);
        expect(await userOn()).toBeUndefined();
      });

      it("works in 'server'", async () => {
        await plant();
        await me().expect(200);
        expect(await userOn()).toBe(OWNER);
      });

      it("an unknown token is 401 in 'none'", async () => {
        testAccess.mode = 'none';
        await me().expect(401);
      });

      it("a database that fails is 500 in 'none', not signed out", async () => {
        auth.setAuthRepository({
          ...repo.auth,
          findSessionWithUser: async () => {
            throw new Error('database is down');
          },
        });
        testAccess.mode = 'none';
        await me().expect(500);
      });
    });

    it('any order of mode change, sign-up, upload, delete, list and download', async () => {
      const actor = fc.constantFrom('anon' as const, OWNER, OTHER);
      const op = fc.oneof(
        fc.record({
          do: fc.constant('mode' as const),
          mode: fc.constantFrom('none' as const, 'demo' as const, 'server' as const),
          downloads: fc.constantFrom('signed-in' as const, 'anyone' as const),
        }),
        fc.record({
          do: fc.constant('sign-up' as const),
          actor: fc.constantFrom(OWNER, OTHER),
        }),
        fc.record({ do: fc.constant('upload' as const), actor }),
        fc.record({ do: fc.constant('delete' as const), actor, file: fc.nat() }),
        fc.record({ do: fc.constant('download' as const), actor, file: fc.nat() }),
        fc.record({ do: fc.constant('list' as const), actor }),
      );

      await fc.assert(
        fc.asyncProperty(fc.array(op, { minLength: 5, maxLength: 25 }), async (ops) => {
          await reset();
          const agents = {
            anon: request.agent(app),
            [OWNER]: request.agent(app),
            [OTHER]: request.agent(app),
          };
          /** Accounts that hold a session cookie. */
          const session = new Map<string, string>();
          /** Every live file and its uploader's account id. */
          const rows: { id: string; owner: string | null }[] = [];

          for (const step of ops) {
            if (step.do === 'mode') {
              testAccess.mode = step.mode;
              testAccess.downloads = step.downloads;
              continue;
            }
            const on = testAccess.mode !== 'none';
            const agent = agents[step.actor]!;
            if (step.do === 'sign-up') {
              if (session.has(step.actor)) continue;
              const res = await agent
                .post('/api/auth/register')
                .send({ email: step.actor, password: PASSWORD });
              expect(res.status).toBe(on ? 201 : 403);
              if (on) session.set(step.actor, res.body.user.id);
              continue;
            }
            const who = on ? (session.get(step.actor) ?? null) : null;
            const refused = on && who === null;
            if (step.do === 'upload') {
              const res = await upload(agent, 'body');
              expect(res.status).toBe(refused ? 401 : 201);
              if (!refused) rows.push({ id: res.body.id, owner: who });
            } else if (step.do === 'list') {
              if (refused) await agent.get('/api/files').expect(401);
              else {
                const mine = rows.filter((r) => r.owner === who).map((r) => r.id);
                expect(await listed(agent)).toEqual(mine.sort());
              }
            } else if (rows.length > 0) {
              const index = step.file % rows.length;
              const row = rows[index]!;
              const own = row.owner === who;
              if (step.do === 'download') {
                const open = on && testAccess.downloads === 'anyone';
                const res = await agent.get(`/api/files/${row.id}`);
                expect(res.status).toBe(open ? 200 : refused ? 401 : own ? 200 : 404);
                // Signed out never reads a file that has an owner, unless downloads are public.
                if (who === null && row.owner !== null && !open) expect(res.status).not.toBe(200);
              } else {
                const res = await agent.delete(`/api/files/${row.id}`);
                expect(res.status).toBe(refused ? 401 : own ? 204 : 404);
                if (res.status === 204) rows.splice(index, 1);
              }
            }
          }
          expect(sessionModes).not.toContain('none');
        }),
        { numRuns: store.runs },
      );
    }, 180_000);
  });
}
