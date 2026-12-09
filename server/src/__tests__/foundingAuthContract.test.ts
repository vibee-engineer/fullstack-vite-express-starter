/**
 * foundingAuthContract.test.ts: `.founding/auth.json` must agree with the code.
 *
 * `.founding/auth.json` is the app's auth model as DATA. founding.dev's checker
 * reads it instead of guessing the cookie name, the user and session tables and
 * the demo email by regex over the source. A wrong declaration is worse than none
 * (the checker would mint a session the app does not accept), so this test pins
 * every field to the code that owns it:
 *
 *   session.cookie           -> SESSION_COOKIE in middleware/auth.ts (imported)
 *   session.users/sessions   -> Postgres: table + column names from the generated Prisma
 *                               client's DMMF (so @@map/@map are honoured)
 *                               Mongo:    collection + paths of the mongoose models (imported)
 *   demoUser.email           -> the upsert in prisma/seed.ts (the only seed; Mongo has none)
 *
 * Change the code, and this fails until the declaration is updated too.
 */

import fs from 'node:fs';
import path from 'node:path';

import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { Session as MongoSession } from '../../mongoose/models/Session';
import { User as MongoUser } from '../../mongoose/models/User';
import { SESSION_COOKIE, setSessionCookie } from '../middleware/auth';
import {
  createMongooseAuthRepository,
  createPrismaAuthRepository,
} from '../repositories/authRepository';

// The Prisma repository reaches its client through this module; capture the row.
const prismaSessionCreate = vi.hoisted(() => vi.fn());
vi.mock('../db/prisma', () => ({ prisma: { session: { create: prismaSessionCreate } } }));

const SERVER_ROOT = path.resolve(import.meta.dirname, '../..');
const REPO_ROOT = path.resolve(SERVER_ROOT, '..');

interface AuthDeclaration {
  version: number;
  demoUser: { email: string };
  session: {
    kind: string;
    cookie: string;
    users: { postgres: string; mongo: string; email: string };
    sessions: {
      postgres: string;
      mongo: string;
      token: string;
      user: string;
      expires: string;
    };
  };
}

const declaration = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, '.founding/auth.json'), 'utf8'),
) as AuthDeclaration;

const seedSource = fs.readFileSync(path.join(SERVER_ROOT, 'prisma/seed.ts'), 'utf8');

type DmmfField = {
  name: string;
  dbName?: string | null;
  kind: string;
  type: string;
};
type DmmfModel = { name: string; dbName?: string | null; fields: readonly DmmfField[] };

/**
 * The table and column names the Prisma client really uses. The generated
 * client's DMMF owns the `@@map` / `@map` mapping, so this is not a second parser
 * of schema.prisma. (PR-3 uses the declared names as SQL table and column names.)
 */
function prismaTable(model: string) {
  const models = Prisma.dmmf.datamodel.models as readonly DmmfModel[];
  const m = models.find((x) => x.name === model);
  if (!m) return null;
  const scalars = m.fields.filter((f) => f.kind !== 'object');
  return {
    table: m.dbName ?? m.name,
    columns: new Set(scalars.map((f) => f.dbName ?? f.name)),
    // This model's OWN relation field to `target` (the runtime DMMF does not expose
    // which scalar is the foreign key, so the key is pinned by name + type below).
    hasRelationTo: (target: string) =>
      m.fields.some((f) => f.kind === 'object' && f.type === target),
    columnType: (col: string) => scalars.find((f) => (f.dbName ?? f.name) === col)?.type,
  };
}

describe('.founding/auth.json agrees with the code', () => {
  const { session } = declaration;

  it('is the version-1 session_table shape, with no key the checker does not read', () => {
    expect(declaration.version).toBe(1);
    expect(session.kind).toBe('session_table');
    // Strict key sets at every level: an unknown key (a password, a note) fails.
    expect(Object.keys(declaration).sort()).toEqual(['demoUser', 'session', 'version']);
    expect(Object.keys(declaration.demoUser).sort()).toEqual(['email']);
    expect(Object.keys(session).sort()).toEqual(['cookie', 'kind', 'sessions', 'users']);
    expect(Object.keys(session.users).sort()).toEqual(['email', 'mongo', 'postgres']);
    expect(Object.keys(session.sessions).sort()).toEqual([
      'expires',
      'mongo',
      'postgres',
      'token',
      'user',
    ]);
  });

  it('names the session cookie the middleware sets', () => {
    expect(session.cookie).toBe(SESSION_COOKIE);
  });

  it('names the Postgres user table and email column the client really uses', () => {
    const users = prismaTable('User');
    expect(users?.table).toBe(session.users.postgres);
    expect(users?.columns).toContain(session.users.email);
  });

  it('names the Postgres session table and its token, user and expiry columns', () => {
    const users = prismaTable('User');
    const sessions = prismaTable('Session');
    expect(sessions?.table).toBe(session.sessions.postgres);
    for (const c of [session.sessions.token, session.sessions.user, session.sessions.expires]) {
      expect(sessions?.columns).toContain(c);
    }
    // Session's OWN relation to User exists (AuthToken's does not count), and the
    // declared user column has the same type as User's id, so it can hold that id.
    expect(sessions?.hasRelationTo('User')).toBe(true);
    expect(sessions?.columnType(session.sessions.user)).toBe(users?.columnType('id'));
  });

  it('names the Mongo collections and fields the mongoose models create', () => {
    expect(MongoUser.collection.name).toBe(session.users.mongo);
    expect(MongoUser.schema.path(session.users.email)).toBeDefined();
    expect(MongoSession.collection.name).toBe(session.sessions.mongo);
    for (const f of [session.sessions.token, session.sessions.user, session.sessions.expires]) {
      expect(MongoSession.schema.path(f)).toBeDefined();
    }
  });

  it('names the demo email the seed upserts', () => {
    expect(declaration.demoUser.email).toBeTruthy();
    expect(seedSource).toContain(`email: '${declaration.demoUser.email}'`);
    // Both upsert keys (where + create) carry it, so a rename in only one is caught.
    expect(seedSource.split(`'${declaration.demoUser.email}'`).length - 1).toBeGreaterThanOrEqual(
      2,
    );
  });

  // v1 semantics: the cookie carries the RAW `sessions.token`, stored as is. If
  // the app starts hashing the stored token, bump `version` so the checker knows.
  describe('runtime behaviour the declaration relies on', () => {
    const stored = { token: 'raw-token-123', userId: 'u1', expiresAt: new Date(Date.now() + 1000) };

    it('sets the cookie under the declared name, with the raw token as its value', () => {
      const cookie = vi.fn();
      const res = { cookie, req: { headers: {} } } as unknown as Response;
      setSessionCookie(res, stored.token);
      expect(cookie.mock.calls[0]?.[0]).toBe(session.cookie);
      expect(cookie.mock.calls[0]?.[1]).toBe(stored.token);
    });

    it('stores the raw token in the Postgres sessions row', async () => {
      await createPrismaAuthRepository().createSession(stored);
      expect(prismaSessionCreate.mock.calls[0]?.[0]?.data?.[session.sessions.token]).toBe(
        stored.token,
      );
    });

    it('stores the raw token in the Mongo sessions document', async () => {
      const create = vi.spyOn(MongoSession, 'create').mockResolvedValue({} as never);
      await createMongooseAuthRepository().createSession(stored);
      expect(create.mock.calls[0]?.[0]).toMatchObject({ [session.sessions.token]: stored.token });
      create.mockRestore();
    });
  });
});
