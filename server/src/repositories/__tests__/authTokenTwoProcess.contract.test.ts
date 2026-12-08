/**
 * authTokenTwoProcess.contract.test.ts — two server processes, one real database.
 *
 * Two module copies (vi.resetModules) stand in for two processes: each has its own
 * per-address queue and stamp counter, and both share one database. The queue cannot
 * serialise across them, so both may win the cooldown and send. The contract: of the
 * links actually sent, at least one still works (a winner replaces only OLDER links).
 *
 *   TEST_DATABASE_URL=postgresql://...   TEST_MONGO_URL=mongodb://127.0.0.1:PORT/scratch
 *
 * Without them these cases are skipped (the repository contract file covers memory).
 */

import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';

const pgUrl = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const mongoUrl = process.env.TEST_MONGO_URL;

async function instance(kind: 'pg' | 'mongo') {
  vi.resetModules();
  const repoMod = await import('../authRepository');
  if (kind === 'mongo') {
    const mongoose = (await import('mongoose')).default;
    if (mongoose.connection.readyState !== 1) await mongoose.connect(mongoUrl!);
  }
  const repo =
    kind === 'pg' ? repoMod.createPrismaAuthRepository() : repoMod.createMongooseAuthRepository();
  repoMod.setAuthRepository(repo);
  const tokens = await import('../../services/auth/tokens');
  return { repo, issue: tokens.issueAuthToken };
}

type Instance = Awaited<ReturnType<typeof instance>>;

const rand = () => Math.random().toString(36).slice(2);
const newUser = (i: Instance) =>
  i.repo.createUser({
    email: `p${Date.now()}_${rand()}@x.test`,
    name: null,
    passwordHash: 'scrypt$aa$bb',
    role: 'owner',
  });

/** How many of these raw tokens still spend. */
async function liveCount(i: Instance, tokens: string[]) {
  let live = 0;
  for (const t of tokens) {
    const h = createHash('sha256').update(t).digest('hex');
    if (await i.repo.consumeAuthToken(h, 'password_reset', new Date())) live += 1;
  }
  return live;
}

afterAll(async () => {
  if (mongoUrl) await (await import('mongoose')).default.disconnect();
  if (pgUrl) await (await import('../../db/prisma')).prisma.$disconnect();
});

for (const kind of ['pg', 'mongo'] as const) {
  const enabled = kind === 'pg' ? Boolean(pgUrl) : Boolean(mongoUrl);
  describe.skipIf(!enabled)(`two processes, one database: ${kind}`, () => {
    it('requests split over two processes: whenever a link is sent, one of the sent links works', async () => {
      const a = await instance(kind);
      const b = await instance(kind);
      for (let round = 0; round < 40; round += 1) {
        const u = await newUser(a);
        const results = await Promise.all(
          Array.from({ length: 8 }, (_, n) => (n % 2 ? a : b).issue(u.id, 'password_reset')),
        );
        const sent = results.filter((t): t is string => t !== null);
        expect(sent.length).toBeGreaterThan(0);
        expect(await liveCount(a, sent)).toBeGreaterThan(0);
      }
    }, 120_000);

    it('clock skew: the second process is 5 ms behind, both send, the first link still works', async () => {
      const a = await instance(kind);
      const b = await instance(kind);
      for (let round = 0; round < 10; round += 1) {
        const u = await newUser(a);
        const startedAt = Date.now();
        const first = await a.issue(u.id, 'password_reset');
        await new Promise((r) => setTimeout(r, 2));
        // The skewed clock reads 5 ms before the first request began, however slow it was.
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(startedAt - 5));
        let second: string | null;
        try {
          second = await b.issue(u.id, 'password_reset');
        } finally {
          vi.useRealTimers();
        }
        // Positive control: the skewed process really did win the cooldown too.
        expect(first).not.toBeNull();
        expect(second).not.toBeNull();
        expect(await liveCount(a, [first!])).toBe(1);
      }
    }, 120_000);
  });
}
