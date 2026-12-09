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
 *   session.users/sessions   -> Postgres: model names + fields in prisma/schema.prisma
 *                               Mongo:    collection + paths of the mongoose models (imported)
 *   demoUser.email           -> the upsert in prisma/seed.ts (the only seed; Mongo has none)
 *
 * Change the code, and this fails until the declaration is updated too.
 */

import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { Session as MongoSession } from '../../mongoose/models/Session';
import { User as MongoUser } from '../../mongoose/models/User';
import { SESSION_COOKIE } from '../middleware/auth';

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

const prismaSchema = fs.readFileSync(path.join(SERVER_ROOT, 'prisma/schema.prisma'), 'utf8');
const seedSource = fs.readFileSync(path.join(SERVER_ROOT, 'prisma/seed.ts'), 'utf8');

/** Field names of one Prisma model, or null when the model does not exist. */
function prismaFields(model: string): Set<string> | null {
  const block = new RegExp(`^model ${model} \\{([\\s\\S]*?)^\\}`, 'm').exec(prismaSchema);
  if (!block) return null;
  const names = (block[1] ?? '')
    .split('\n')
    .map((line) => /^\s*([A-Za-z_]\w*)\s+\S/.exec(line)?.[1])
    .filter((n): n is string => Boolean(n) && n !== 'model');
  return new Set(names);
}

describe('.founding/auth.json agrees with the code', () => {
  const { session } = declaration;

  it('is the version-1 session_table shape the checker reads', () => {
    expect(declaration.version).toBe(1);
    expect(session.kind).toBe('session_table');
    expect(Object.keys(declaration).sort()).toEqual(['demoUser', 'session', 'version']);
    expect(Object.keys(session).sort()).toEqual(['cookie', 'kind', 'sessions', 'users']);
  });

  it('names the session cookie the middleware sets', () => {
    expect(session.cookie).toBe(SESSION_COOKIE);
  });

  it('names the Postgres user model and its email field (prisma/schema.prisma)', () => {
    const fields = prismaFields(session.users.postgres);
    expect(fields).not.toBeNull();
    expect(fields).toContain(session.users.email);
  });

  it('names the Postgres session model and its token, user and expiry fields', () => {
    const fields = prismaFields(session.sessions.postgres);
    expect(fields).not.toBeNull();
    for (const f of [session.sessions.token, session.sessions.user, session.sessions.expires]) {
      expect(fields).toContain(f);
    }
    // The user field is the foreign key to the declared user model.
    expect(prismaSchema).toMatch(
      new RegExp(
        `${session.sessions.user}\\s+String[\\s\\S]*?${session.users.postgres}\\s+@relation`,
      ),
    );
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
});
