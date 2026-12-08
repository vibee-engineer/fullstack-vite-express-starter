/**
 * authTokenRepository.contract.test.ts — the one contract every AuthRepository
 * implementation keeps for tokens, session revocation and verification.
 *
 * The in-memory repository always runs. The Postgres (Prisma) and Mongo
 * (Mongoose) repositories run the SAME cases when a scratch database is given:
 *
 *   TEST_DATABASE_URL=postgresql://...  (schema migrated: `prisma migrate deploy`)
 *   TEST_MONGO_URL=mongodb://127.0.0.1:PORT/scratch
 *
 * Without them those two are skipped, so a plain `npm test` needs no database.
 * Run them whenever you touch authRepository.ts.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const pgUrl = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  // The Prisma client reads DATABASE_URL when its module loads.
  if (url) process.env.DATABASE_URL = url;
  return url;
});
const mongoUrl = process.env.TEST_MONGO_URL;

import {
  createMemoryAuthRepository,
  createMongooseAuthRepository,
  createPrismaAuthRepository,
  type AuthRepository,
} from '../authRepository';

interface Impl {
  name: string;
  make: () => AuthRepository;
  enabled: boolean;
}

const impls: Impl[] = [
  { name: 'memory', make: createMemoryAuthRepository, enabled: true },
  { name: 'prisma (Postgres)', make: createPrismaAuthRepository, enabled: Boolean(pgUrl) },
  { name: 'mongoose (Mongo)', make: createMongooseAuthRepository, enabled: Boolean(mongoUrl) },
];

let seq = 0;
const unique = (p: string) => `${p}_${Date.now().toString(36)}_${(seq += 1)}`;

beforeAll(async () => {
  if (mongoUrl) {
    const mongoose = (await import('mongoose')).default;
    await mongoose.connect(mongoUrl);
  }
});
afterAll(async () => {
  if (mongoUrl) await (await import('mongoose')).default.disconnect();
  if (pgUrl) await (await import('../../db/prisma')).prisma.$disconnect();
});

for (const impl of impls) {
  describe.skipIf(!impl.enabled)(`AuthRepository contract: ${impl.name}`, () => {
    const repo = impl.make();
    const future = () => new Date(Date.now() + 60 * 60 * 1000);

    async function user() {
      return repo.createUser({
        email: `${unique('u')}@acme.com`,
        name: null,
        passwordHash: 'scrypt$aa$bb',
        role: 'owner',
      });
    }
    const tokenFor = (
      userId: string,
      purpose: 'password_reset' | 'email_verify',
      hash = unique('h'),
      expiresAt = future(),
    ) => repo.createAuthToken({ tokenHash: hash, userId, purpose, expiresAt }).then(() => hash);

    it('a new user has no emailVerifiedAt; markEmailVerified stamps it once and keeps the first stamp', async () => {
      const u = await user();
      expect(u.emailVerifiedAt).toBeNull();
      const first = new Date('2030-01-01T00:00:00Z');
      await repo.markEmailVerified(u.id, first);
      await repo.markEmailVerified(u.id, new Date('2031-01-01T00:00:00Z'));
      expect((await repo.findUserById(u.id))?.emailVerifiedAt?.toISOString()).toBe(
        first.toISOString(),
      );
    });

    it('setPasswordHash replaces the hash', async () => {
      const u = await user();
      await repo.setPasswordHash(u.id, 'scrypt$cc$dd');
      expect((await repo.findUserById(u.id))?.passwordHash).toBe('scrypt$cc$dd');
    });

    it("deleteSessionsForUser removes every session of that user and no one else's", async () => {
      const a = await user();
      const b = await user();
      for (const t of ['a1', 'a2', 'b1']) {
        await repo.createSession({
          token: unique(t),
          userId: t.startsWith('a') ? a.id : b.id,
          expiresAt: future(),
        });
      }
      const keep = unique('keep');
      await repo.createSession({ token: keep, userId: b.id, expiresAt: future() });
      expect(await repo.deleteSessionsForUser(a.id)).toBe(2);
      expect(await repo.deleteSessionsForUser(a.id)).toBe(0);
      expect(await repo.findSessionWithUser(keep)).not.toBeNull();
    });

    it('consumeAuthToken spends a token once', async () => {
      const u = await user();
      const hash = await tokenFor(u.id, 'password_reset');
      expect(await repo.consumeAuthToken(hash, 'password_reset', new Date())).toEqual({
        userId: u.id,
      });
      expect(await repo.consumeAuthToken(hash, 'password_reset', new Date())).toBeNull();
    });

    it('two concurrent spends: exactly one wins', async () => {
      const u = await user();
      const hash = await tokenFor(u.id, 'password_reset');
      const results = await Promise.all([
        repo.consumeAuthToken(hash, 'password_reset', new Date()),
        repo.consumeAuthToken(hash, 'password_reset', new Date()),
        repo.consumeAuthToken(hash, 'password_reset', new Date()),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('refuses a token of another purpose, an unknown hash, and an expired token', async () => {
      const u = await user();
      const hash = await tokenFor(u.id, 'email_verify');
      expect(await repo.consumeAuthToken(hash, 'password_reset', new Date())).toBeNull();
      expect(await repo.consumeAuthToken(unique('nope'), 'email_verify', new Date())).toBeNull();
      const old = await tokenFor(u.id, 'password_reset', unique('h'), new Date(Date.now() - 1000));
      expect(await repo.consumeAuthToken(old, 'password_reset', new Date())).toBeNull();
      // positive control: the right purpose still works
      expect(await repo.consumeAuthToken(hash, 'email_verify', new Date())).toEqual({
        userId: u.id,
      });
    });

    it('invalidateAuthTokens kills unused tokens of that purpose only, and the rows still count for the cooldown', async () => {
      const u = await user();
      const reset = await tokenFor(u.id, 'password_reset');
      const verify = await tokenFor(u.id, 'email_verify');
      const before = new Date(Date.now() - 60_000);
      expect(await repo.countAuthTokensSince(u.id, 'password_reset', before)).toBe(1);
      await repo.invalidateAuthTokens(u.id, 'password_reset', new Date());
      expect(await repo.consumeAuthToken(reset, 'password_reset', new Date())).toBeNull();
      expect(await repo.countAuthTokensSince(u.id, 'password_reset', before)).toBe(1);
      expect(await repo.consumeAuthToken(verify, 'email_verify', new Date())).toEqual({
        userId: u.id,
      });
    });

    it('countAuthTokensSince counts by creation time, per user and purpose', async () => {
      const a = await user();
      const b = await user();
      await tokenFor(a.id, 'password_reset');
      await tokenFor(a.id, 'password_reset');
      await tokenFor(b.id, 'password_reset');
      const since = new Date(Date.now() - 60_000);
      expect(await repo.countAuthTokensSince(a.id, 'password_reset', since)).toBe(2);
      expect(await repo.countAuthTokensSince(a.id, 'email_verify', since)).toBe(0);
      expect(
        await repo.countAuthTokensSince(a.id, 'password_reset', new Date(Date.now() + 60_000)),
      ).toBe(0);
    });

    it('deleteExpiredAuthTokens removes only what expired before the cutoff', async () => {
      const u = await user();
      const oldHash = await tokenFor(
        u.id,
        'password_reset',
        unique('h'),
        new Date(Date.now() - 48 * 3600_000),
      );
      const liveHash = await tokenFor(u.id, 'email_verify');
      await repo.deleteExpiredAuthTokens(new Date(Date.now() - 24 * 3600_000));
      // The old row is gone (a spend finds nothing) and the live one still works.
      expect(
        await repo.consumeAuthToken(
          oldHash,
          'password_reset',
          new Date(Date.now() - 49 * 3600_000),
        ),
      ).toBeNull();
      expect(await repo.consumeAuthToken(liveHash, 'email_verify', new Date())).toEqual({
        userId: u.id,
      });
    });
  });
}
