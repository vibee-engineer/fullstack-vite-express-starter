/**
 * authRepository.ts — persistence seam for auth, mirroring taskRepository.
 *
 * The auth SERVICE (../services/auth) never imports Prisma or mongoose; it
 * depends only on this interface, so the same register/login/session logic runs
 * on Postgres, Mongo, or the in-memory store (SKIP_DB / tests) unchanged.
 *
 * Two internal shapes cross this seam that are NOT the wire type:
 *   - `StoredUser` carries `passwordHash` (never serialized to a client).
 *   - `StoredSession` carries the raw token + expiry.
 * The service maps `StoredUser` → the `AuthUser` wire type (dropping the hash)
 * before anything reaches a response.
 */

import { isMongo, isPostgres } from '../env';
import type { UserRole } from '@shared/types';

/** A user row as auth needs it internally — includes the password hash. */
export interface StoredUser {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  passwordHash: string | null;
  /** When the address was proven (verify-email or a completed reset); null until then. */
  emailVerifiedAt: Date | null;
}

/** What an emailed single-use token is for. */
export type AuthTokenPurpose = 'password_reset' | 'email_verify';

/** An emailed token as stored: ONLY its sha256 (never the token itself). */
export interface StoredAuthToken {
  tokenHash: string;
  userId: string;
  purpose: AuthTokenPurpose;
  expiresAt: Date;
  /** Creation time; the database stamps it when absent. The throttle passes a strictly increasing one so its order is exact. */
  createdAt?: Date;
}

/** A session row. `expiresAt` is a real Date; expiry is enforced by the service. */
export interface StoredSession {
  token: string;
  userId: string;
  expiresAt: Date;
}

export interface NewUser {
  email: string;
  name: string | null;
  /** null = no password: a Google-only account, or an invite not yet accepted. */
  passwordHash: string | null;
  role: UserRole;
}

/** An outside sign-in provider. Today only Google (through Founding Dev's broker). */
export type IdentityProvider = 'google';

/** A link from an outside identity to a user. `subject` is the provider's stable id for the person. */
export interface StoredIdentity {
  provider: IdentityProvider;
  subject: string;
  userId: string;
}

export interface AuthRepository {
  /** Email must already be normalized (trimmed + lowercased) by the caller. */
  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(id: string): Promise<StoredUser | null>;
  /** Total users — decides whether a registrant is the first (owner). */
  /**
   * Accounts that can sign in (passwordHash set). A seeded profile with no
   * password (prisma/seed.ts's demo user) does not count, so the creator's own
   * first sign-up on a freshly seeded app is still the owner.
   */
  countLoginUsers(): Promise<number>;
  /** Throws `EMAIL_TAKEN` (see below) when the email collides. */
  createUser(input: NewUser): Promise<StoredUser>;
  createSession(input: StoredSession): Promise<StoredSession>;
  /** Session + its user in one hop. `null` if the token is unknown. */
  findSessionWithUser(token: string): Promise<{ session: StoredSession; user: StoredUser } | null>;
  /** `false` when no session matched. */
  deleteSession(token: string): Promise<boolean>;
  /** Revoke EVERY session of a user (a password reset signs the account out everywhere). Returns how many. */
  deleteSessionsForUser(userId: string): Promise<number>;
  /** `null` removes the password (the account can then sign in only another way, or set one by reset). */
  setPasswordHash(userId: string, passwordHash: string | null): Promise<void>;
  setRole(userId: string, role: UserRole): Promise<void>;
  /** The user an outside identity is linked to, or `null` when it is not linked yet. */
  findUserByIdentity(provider: IdentityProvider, subject: string): Promise<StoredUser | null>;
  /**
   * Link an identity to a user. Idempotent, and race-safe: `(provider, subject)` is unique,
   * so when two first sign-ins race, exactly one link is stored. Resolves the id of the user
   * the identity is linked to afterwards, which is the earlier winner's on a lost race.
   */
  linkIdentity(identity: StoredIdentity): Promise<string>;
  /** An app setting (a small string value), or `null` when it was never set. */
  getSetting(key: string): Promise<string | null>;
  /** Create or replace an app setting. */
  setSetting(key: string, value: string): Promise<void>;
  /** Stamp `emailVerifiedAt` unless it is already set. */
  markEmailVerified(userId: string, at: Date): Promise<void>;
  createAuthToken(token: StoredAuthToken): Promise<void>;
  /**
   * Atomically spend a token: it must match `purpose`, be unused and unexpired.
   * Exactly one of two concurrent callers gets the user id; the other gets null.
   */
  consumeAuthToken(
    tokenHash: string,
    purpose: AuthTokenPurpose,
    now: Date,
  ): Promise<{ userId: string } | null>;
  /**
   * Mark every unused token of this purpose as used (a newer one replaces them), except
   * `exceptTokenHash`. With `createdBefore`, only rows created strictly before it are marked,
   * so a winner replaces older links and never one a concurrent process issued after it.
   * Rows stay for the cooldown count.
   */
  invalidateAuthTokens(
    userId: string,
    purpose: AuthTokenPurpose,
    now: Date,
    exceptTokenHash?: string,
    createdBefore?: Date,
  ): Promise<void>;
  /**
   * Tokens of this purpose CREATED since `since` (used or not), oldest first (a same-millisecond tie is
   * broken the same way for every reader: insertion order in memory, tokenHash on the databases). The per-address throttle inserts first, then reads this list: the oldest row
   * in the window wins, so concurrent requests cannot all pass a check-then-insert.
   */
  listAuthTokensSince(
    userId: string,
    purpose: AuthTokenPurpose,
    since: Date,
  ): Promise<{ tokenHash: string; createdAt: Date }[]>;
  /** Delete one token row by its hash (a throttled request removes its own row so it never counts). */
  deleteAuthToken(tokenHash: string): Promise<void>;
  /** Delete rows that expired before `before`. Postgres has no TTL index, so the service sweeps lazily. */
  deleteExpiredAuthTokens(before: Date): Promise<void>;
}

/**
 * Sentinel thrown by `createUser` on a duplicate email. The service catches it
 * and turns it into a clean 409 rather than leaking a Prisma/Mongo error.
 */
export class EmailTakenError extends Error {
  constructor() {
    super('EMAIL_TAKEN');
    this.name = 'EmailTakenError';
  }
}

/** Prisma unique-constraint violation. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
}

/** Mongo duplicate-key violation. */
function isMongoDuplicate(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}

// ---------------------------------------------------------------------------
// Prisma / Postgres
// ---------------------------------------------------------------------------

export function createPrismaAuthRepository(): AuthRepository {
  const db = async () => (await import('../db/prisma')).prisma;

  const toUser = (row: {
    id: string;
    email: string;
    name: string | null;
    role: string;
    passwordHash: string | null;
    emailVerifiedAt: Date | null;
  }): StoredUser => ({
    id: row.id,
    email: row.email,
    name: row.name ?? null,
    role: row.role as UserRole,
    passwordHash: row.passwordHash ?? null,
    emailVerifiedAt: row.emailVerifiedAt ?? null,
  });

  return {
    async findUserByEmail(email) {
      const prisma = await db();
      const row = await prisma.user.findUnique({ where: { email } });
      return row ? toUser(row) : null;
    },

    async findUserById(id) {
      const prisma = await db();
      const row = await prisma.user.findUnique({ where: { id } });
      return row ? toUser(row) : null;
    },

    async countLoginUsers() {
      const prisma = await db();
      return prisma.user.count({ where: { passwordHash: { not: null } } });
    },

    async createUser(input) {
      const prisma = await db();
      try {
        const row = await prisma.user.create({
          data: {
            email: input.email,
            name: input.name,
            passwordHash: input.passwordHash,
            role: input.role,
          },
        });
        return toUser(row);
      } catch (err) {
        if (isUniqueViolation(err)) throw new EmailTakenError();
        throw err;
      }
    },

    async createSession(input) {
      const prisma = await db();
      await prisma.session.create({
        data: { token: input.token, userId: input.userId, expiresAt: input.expiresAt },
      });
      return input;
    },

    async findSessionWithUser(token) {
      const prisma = await db();
      const row = await prisma.session.findUnique({
        where: { token },
        include: { user: true },
      });
      if (!row) return null;
      return {
        session: { token: row.token, userId: row.userId, expiresAt: row.expiresAt },
        user: toUser(row.user),
      };
    },

    async deleteSession(token) {
      const prisma = await db();
      const { count } = await prisma.session.deleteMany({ where: { token } });
      return count > 0;
    },

    async deleteSessionsForUser(userId) {
      const prisma = await db();
      const { count } = await prisma.session.deleteMany({ where: { userId } });
      return count;
    },

    async setPasswordHash(userId, passwordHash) {
      const prisma = await db();
      await prisma.user.update({ where: { id: userId }, data: { passwordHash } });
    },

    async setRole(userId, role) {
      const prisma = await db();
      await prisma.user.update({ where: { id: userId }, data: { role } });
    },

    async findUserByIdentity(provider, subject) {
      const prisma = await db();
      const row = await prisma.authIdentity.findUnique({
        where: { provider_subject: { provider, subject } },
        include: { user: true },
      });
      return row ? toUser(row.user) : null;
    },

    async linkIdentity({ provider, subject, userId }) {
      const prisma = await db();
      try {
        await prisma.authIdentity.create({ data: { provider, subject, userId } });
        return userId;
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const row = await prisma.authIdentity.findUnique({
          where: { provider_subject: { provider, subject } },
        });
        if (!row) throw err;
        return row.userId;
      }
    },

    async getSetting(key) {
      const prisma = await db();
      const row = await prisma.appSetting.findUnique({ where: { key } });
      return row ? row.value : null;
    },

    async setSetting(key, value) {
      const prisma = await db();
      await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    },

    async markEmailVerified(userId, at) {
      const prisma = await db();
      await prisma.user.updateMany({
        where: { id: userId, emailVerifiedAt: null },
        data: { emailVerifiedAt: at },
      });
    },

    async createAuthToken(token) {
      const prisma = await db();
      await prisma.authToken.create({ data: { ...token } });
    },

    async consumeAuthToken(tokenHash, purpose, now) {
      const prisma = await db();
      // One conditional UPDATE: of two concurrent spends exactly one matches.
      const { count } = await prisma.authToken.updateMany({
        where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (count !== 1) return null;
      const row = await prisma.authToken.findUnique({ where: { tokenHash } });
      return row ? { userId: row.userId } : null;
    },

    async invalidateAuthTokens(userId, purpose, now, exceptTokenHash, createdBefore) {
      const prisma = await db();
      await prisma.authToken.updateMany({
        where: {
          userId,
          purpose,
          usedAt: null,
          ...(exceptTokenHash ? { NOT: { tokenHash: exceptTokenHash } } : {}),
          ...(createdBefore ? { createdAt: { lt: createdBefore } } : {}),
        },
        data: { usedAt: now },
      });
    },

    async listAuthTokensSince(userId, purpose, since) {
      const prisma = await db();
      const rows = await prisma.authToken.findMany({
        where: { userId, purpose, createdAt: { gte: since } },
        select: { tokenHash: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }, { tokenHash: 'asc' }],
      });
      return rows;
    },

    async deleteAuthToken(tokenHash) {
      const prisma = await db();
      await prisma.authToken.deleteMany({ where: { tokenHash } });
    },

    async deleteExpiredAuthTokens(before) {
      const prisma = await db();
      await prisma.authToken.deleteMany({ where: { expiresAt: { lt: before } } });
    },
  };
}

// ---------------------------------------------------------------------------
// Mongoose / Mongo
// ---------------------------------------------------------------------------

export function createMongooseAuthRepository(): AuthRepository {
  const users = async () => (await import('../../mongoose/models/User')).User;
  const sessions = async () => (await import('../../mongoose/models/Session')).Session;
  const authTokens = async () => (await import('../../mongoose/models/AuthToken')).AuthToken;
  const identities = async () => {
    const { AuthIdentity } = await import('../../mongoose/models/AuthIdentity');
    // Wait for the unique (provider, subject) index: on a brand-new database it is built in
    // the background, and the first sign-ins could race it, store two links for one identity
    // and leave the index unbuildable for good.
    await AuthIdentity.init();
    return AuthIdentity;
  };
  const settings = async () => {
    const { AppSetting } = await import('../../mongoose/models/AppSetting');
    // Wait for the unique `key` index: on a brand-new database the first concurrent
    // upserts would otherwise race its build and could store two rows for one key.
    await AppSetting.init();
    return AppSetting;
  };

  const toUser = (doc: {
    _id: unknown;
    email: string;
    name: string | null;
    role?: string;
    passwordHash?: string | null;
    emailVerifiedAt?: Date | null;
  }): StoredUser => ({
    id: String(doc._id),
    email: doc.email,
    name: doc.name ?? null,
    role: (doc.role as UserRole) ?? 'owner',
    passwordHash: doc.passwordHash ?? null,
    emailVerifiedAt: doc.emailVerifiedAt ?? null,
  });

  return {
    async findUserByEmail(email) {
      const User = await users();
      const doc = await User.findOne({ email }).exec();
      return doc ? toUser(doc) : null;
    },

    async findUserById(id) {
      const User = await users();
      const doc = await User.findById(id).exec();
      return doc ? toUser(doc) : null;
    },

    async countLoginUsers() {
      const User = await users();
      return User.countDocuments({ passwordHash: { $ne: null } }).exec();
    },

    async createUser(input) {
      const User = await users();
      try {
        const doc = await User.create({
          email: input.email,
          name: input.name,
          passwordHash: input.passwordHash,
          role: input.role,
        });
        return toUser(doc);
      } catch (err) {
        if (isMongoDuplicate(err)) throw new EmailTakenError();
        throw err;
      }
    },

    async createSession(input) {
      const Session = await sessions();
      await Session.create({
        token: input.token,
        userId: input.userId,
        expiresAt: input.expiresAt,
      });
      return input;
    },

    async findSessionWithUser(token) {
      const Session = await sessions();
      const sessionDoc = await Session.findOne({ token }).exec();
      if (!sessionDoc) return null;
      const User = await users();
      const userDoc = await User.findById(sessionDoc.userId).exec();
      if (!userDoc) return null;
      return {
        session: {
          token: sessionDoc.token,
          userId: String(sessionDoc.userId),
          expiresAt: sessionDoc.expiresAt,
        },
        user: toUser(userDoc),
      };
    },

    async deleteSession(token) {
      const Session = await sessions();
      const { deletedCount } = await Session.deleteOne({ token }).exec();
      return (deletedCount ?? 0) > 0;
    },

    async deleteSessionsForUser(userId) {
      const Session = await sessions();
      const { deletedCount } = await Session.deleteMany({ userId }).exec();
      return deletedCount ?? 0;
    },

    async setPasswordHash(userId, passwordHash) {
      const User = await users();
      await User.updateOne({ _id: userId }, { $set: { passwordHash } }).exec();
    },

    async setRole(userId, role) {
      const User = await users();
      await User.updateOne({ _id: userId }, { $set: { role } }).exec();
    },

    async findUserByIdentity(provider, subject) {
      const AuthIdentity = await identities();
      const link = await AuthIdentity.findOne({ provider, subject }).exec();
      if (!link) return null;
      const User = await users();
      const doc = await User.findById(link.userId).exec();
      return doc ? toUser(doc) : null;
    },

    async linkIdentity({ provider, subject, userId }) {
      const AuthIdentity = await identities();
      try {
        await AuthIdentity.create({ provider, subject, userId });
        return userId;
      } catch (err) {
        if (!isMongoDuplicate(err)) throw err;
        const link = await AuthIdentity.findOne({ provider, subject }).exec();
        if (!link) throw err;
        return String(link.userId);
      }
    },

    async getSetting(key) {
      const AppSetting = await settings();
      const row = await AppSetting.findOne({ key }).exec();
      return row ? row.value : null;
    },

    async setSetting(key, value) {
      const AppSetting = await settings();
      await AppSetting.updateOne({ key }, { $set: { value } }, { upsert: true }).exec();
    },

    async markEmailVerified(userId, at) {
      const User = await users();
      await User.updateOne(
        { _id: userId, emailVerifiedAt: null },
        { $set: { emailVerifiedAt: at } },
      ).exec();
    },

    async createAuthToken(token) {
      const AuthToken = await authTokens();
      await AuthToken.create({ ...token });
    },

    async consumeAuthToken(tokenHash, purpose, now) {
      const AuthToken = await authTokens();
      // One atomic find-and-update: of two concurrent spends exactly one matches.
      const doc = await AuthToken.findOneAndUpdate(
        { tokenHash, purpose, usedAt: null, expiresAt: { $gt: now } },
        { $set: { usedAt: now } },
      ).exec();
      return doc ? { userId: String(doc.userId) } : null;
    },

    async invalidateAuthTokens(userId, purpose, now, exceptTokenHash, createdBefore) {
      const AuthToken = await authTokens();
      await AuthToken.updateMany(
        {
          userId,
          purpose,
          usedAt: null,
          ...(exceptTokenHash ? { tokenHash: { $ne: exceptTokenHash } } : {}),
          ...(createdBefore ? { createdAt: { $lt: createdBefore } } : {}),
        },
        { $set: { usedAt: now } },
      ).exec();
    },

    async listAuthTokensSince(userId, purpose, since) {
      const AuthToken = await authTokens();
      const rows = await AuthToken.find({ userId, purpose, createdAt: { $gte: since } })
        .select({ tokenHash: 1, createdAt: 1 })
        .sort({ createdAt: 1, tokenHash: 1 })
        .lean()
        .exec();
      return rows.map((r) => ({ tokenHash: r.tokenHash, createdAt: r.createdAt }));
    },

    async deleteAuthToken(tokenHash) {
      const AuthToken = await authTokens();
      await AuthToken.deleteOne({ tokenHash }).exec();
    },

    async deleteExpiredAuthTokens(before) {
      const AuthToken = await authTokens();
      await AuthToken.deleteMany({ expiresAt: { $lt: before } }).exec();
    },
  };
}

// ---------------------------------------------------------------------------
// In-memory (SKIP_DB=1 dev mode + unit tests)
// ---------------------------------------------------------------------------

export function createMemoryAuthRepository(): AuthRepository {
  const usersById = new Map<string, StoredUser>();
  const usersByEmail = new Map<string, StoredUser>();
  const sessionsByToken = new Map<string, StoredSession>();
  const identityUser = new Map<string, string>();
  const identityKey = (provider: string, subject: string) => `${provider}\u0000${subject}`;
  const settingsByKey = new Map<string, string>();
  const tokensByHash = new Map<
    string,
    StoredAuthToken & { usedAt: Date | null; createdAt: Date; seq: number }
  >();
  let tokenSeq = 0;
  let counter = 0;

  const nextId = () => `mem_user_${++counter}_${Date.now().toString(36)}`;

  return {
    async findUserByEmail(email) {
      return usersByEmail.get(email) ?? null;
    },

    async findUserById(id) {
      return usersById.get(id) ?? null;
    },

    async countLoginUsers() {
      return [...usersById.values()].filter((u) => u.passwordHash != null).length;
    },

    async createUser(input) {
      if (usersByEmail.has(input.email)) throw new EmailTakenError();
      const user: StoredUser = {
        id: nextId(),
        email: input.email,
        name: input.name,
        role: input.role,
        passwordHash: input.passwordHash,
        emailVerifiedAt: null,
      };
      usersById.set(user.id, user);
      usersByEmail.set(user.email, user);
      return user;
    },

    async createSession(input) {
      sessionsByToken.set(input.token, input);
      return input;
    },

    async findSessionWithUser(token) {
      const session = sessionsByToken.get(token);
      if (!session) return null;
      const user = usersById.get(session.userId);
      if (!user) return null;
      return { session, user };
    },

    async deleteSession(token) {
      return sessionsByToken.delete(token);
    },

    async deleteSessionsForUser(userId) {
      let n = 0;
      for (const [token, session] of sessionsByToken) {
        if (session.userId === userId) {
          sessionsByToken.delete(token);
          n += 1;
        }
      }
      return n;
    },

    async setPasswordHash(userId, passwordHash) {
      const user = usersById.get(userId);
      if (user) user.passwordHash = passwordHash;
    },

    async setRole(userId, role) {
      const user = usersById.get(userId);
      if (user) user.role = role;
    },

    async findUserByIdentity(provider, subject) {
      const userId = identityUser.get(identityKey(provider, subject));
      return userId ? (usersById.get(userId) ?? null) : null;
    },

    async linkIdentity({ provider, subject, userId }) {
      const key = identityKey(provider, subject);
      const existing = identityUser.get(key);
      if (existing) return existing;
      identityUser.set(key, userId);
      return userId;
    },

    async getSetting(key) {
      return settingsByKey.get(key) ?? null;
    },

    async setSetting(key, value) {
      settingsByKey.set(key, value);
    },

    async markEmailVerified(userId, at) {
      const user = usersById.get(userId);
      if (user && !user.emailVerifiedAt) user.emailVerifiedAt = at;
    },

    async createAuthToken(token) {
      tokensByHash.set(token.tokenHash, {
        ...token,
        usedAt: null,
        createdAt: token.createdAt ?? new Date(),
        seq: (tokenSeq += 1),
      });
    },

    async consumeAuthToken(tokenHash, purpose, now) {
      const row = tokensByHash.get(tokenHash);
      if (
        !row ||
        row.purpose !== purpose ||
        row.usedAt ||
        row.expiresAt.getTime() <= now.getTime()
      ) {
        return null;
      }
      row.usedAt = now;
      return { userId: row.userId };
    },

    async invalidateAuthTokens(userId, purpose, now, exceptTokenHash, createdBefore) {
      for (const row of tokensByHash.values()) {
        if (
          row.userId === userId &&
          row.purpose === purpose &&
          !row.usedAt &&
          row.tokenHash !== exceptTokenHash &&
          (!createdBefore || row.createdAt < createdBefore)
        ) {
          row.usedAt = now;
        }
      }
    },

    async listAuthTokensSince(userId, purpose, since) {
      return [...tokensByHash.values()]
        .filter((r) => r.userId === userId && r.purpose === purpose && r.createdAt >= since)
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime() || x.seq - y.seq)
        .map((r) => ({ tokenHash: r.tokenHash, createdAt: r.createdAt }));
    },

    async deleteAuthToken(tokenHash) {
      tokensByHash.delete(tokenHash);
    },

    async deleteExpiredAuthTokens(before) {
      for (const [hash, row] of tokensByHash) {
        if (row.expiresAt < before) tokensByHash.delete(hash);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Selector
// ---------------------------------------------------------------------------

let cached: AuthRepository | null = null;

/** Memoized — the backend is resolved once per process. */
export function getAuthRepository(): AuthRepository {
  if (!cached) {
    cached = isPostgres
      ? createPrismaAuthRepository()
      : isMongo
        ? createMongooseAuthRepository()
        : createMemoryAuthRepository();
  }
  return cached;
}

/** Test/dev hook — swap the active repository. Pass `null` to reset. */
export function setAuthRepository(repo: AuthRepository | null): void {
  cached = repo;
}
