/**
 * googleLink.test.ts — signInWithGoogle against the in-memory repository, and
 * the owner rule (D9) it shares with register.
 *
 * One case per branch: an identity already linked; same email and verified
 * (link, keep everything); same email and NOT verified (D16: link, end every
 * session, remove the password); a new person; the builder's addresses become
 * owner, a stranger who signs in first does not, and typing the builder's
 * address into the register form never grants owner until it is proven. No broker, no HTTP: the
 * identity is what POST /api/app-auth/token returned.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { env } from '../../../env';
import { TEST_APP_ID } from '../../../__tests__/brokerApp';
import {
  createMemoryAuthRepository,
  setAuthRepository,
  type AuthRepository,
} from '../../../repositories/authRepository';
import { GoogleSignInError } from '@shared/googleSignIn';
import { createInvite, setSignInAccess } from '../access';
import { signInWithGoogle, type GoogleIdentity } from '../googleLink';
import { verifyEmailToken } from '../emailVerification';
import { isOwnerEmail, login, register, verifySession } from '../index';
import { hashPassword } from '../password';
import { resetPassword } from '../passwordReset';
import { issueAuthToken } from '../tokens';

let repo: AuthRepository;

const BUILDER = 'builder@acme.com';
const BUILDER_GOOGLE = 'builder.personal@gmail.com';

function googleOn(): void {
  env.FDEV_AUTH_URL = 'https://api.example.test';
  env.FDEV_AUTH_APP_ID = TEST_APP_ID;
  env.FDEV_AUTH_APP_SECRET = 'test-secret';
  env.FDEV_OWNER_EMAIL = BUILDER;
  env.FDEV_OWNER_GOOGLE_EMAIL = BUILDER_GOOGLE;
}

function googleOff(): void {
  env.FDEV_AUTH_URL = undefined;
  env.FDEV_AUTH_APP_ID = undefined;
  env.FDEV_AUTH_APP_SECRET = undefined;
  env.FDEV_OWNER_EMAIL = undefined;
  env.FDEV_OWNER_GOOGLE_EMAIL = undefined;
}

let subSeq = 0;
function identity(email: string, extra: Partial<GoogleIdentity> = {}): GoogleIdentity {
  return { sub: `sub_${(subSeq += 1)}`, email, email_verified: true, name: 'Pat', ...extra };
}

async function passwordUser(email: string, verified: boolean, role: 'owner' | 'staff' = 'staff') {
  const user = await repo.createUser({
    email,
    name: null,
    passwordHash: await hashPassword('password123'),
    role,
  });
  if (verified) await repo.markEmailVerified(user.id, new Date());
  return user;
}

beforeEach(() => {
  repo = createMemoryAuthRepository();
  setAuthRepository(repo);
  googleOn();
});

afterEach(() => {
  setAuthRepository(null);
  googleOff();
});

describe('signInWithGoogle: a new person', () => {
  it('creates a passwordless, verified staff account, links it and starts a session', async () => {
    const result = await signInWithGoogle(identity('New.Person@Example.com '));
    expect(result.user).toMatchObject({
      email: 'new.person@example.com',
      role: 'staff',
      name: 'Pat',
    });
    expect(await verifySession(result.token)).toMatchObject({ id: result.user.id });
    const stored = await repo.findUserById(result.user.id);
    expect(stored?.passwordHash).toBeNull();
    expect(stored?.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('a second sign-in finds the same user by sub, even after the Google email changed', async () => {
    const id = identity('pat@example.com');
    const first = await signInWithGoogle(id);
    const again = await signInWithGoogle({ ...id, email: 'pat.renamed@example.com' });
    expect(again.user.id).toBe(first.user.id);
    expect(again.user.email).toBe('pat@example.com');
    expect(again.token).not.toBe(first.token);
  });

  it('concurrent first sign-ins of one identity make one user', async () => {
    const id = identity('race@example.com');
    const results = await Promise.all([
      signInWithGoogle(id),
      signInWithGoogle(id),
      signInWithGoogle(id),
    ]);
    expect(new Set(results.map((r) => r.user.id)).size).toBe(1);
  });
});

describe('signInWithGoogle: same email as an email + password account (D16)', () => {
  it('verified: links to it and keeps its password and sessions', async () => {
    const existing = await passwordUser('pat@example.com', true);
    const old = await login({ email: 'pat@example.com', password: 'password123' });

    const result = await signInWithGoogle(identity('pat@example.com'));

    expect(result.user.id).toBe(existing.id);
    expect(await verifySession(old!.token)).not.toBeNull();
    expect(await login({ email: 'pat@example.com', password: 'password123' })).not.toBeNull();
  });

  it('NOT verified: links, ends every earlier session, removes the password, marks the address verified', async () => {
    const existing = await passwordUser('pat@example.com', false);
    const squatter1 = await login({ email: 'pat@example.com', password: 'password123' });
    const squatter2 = await login({ email: 'pat@example.com', password: 'password123' });

    const result = await signInWithGoogle(identity('pat@example.com'));

    expect(result.user.id).toBe(existing.id);
    expect(await verifySession(squatter1!.token)).toBeNull();
    expect(await verifySession(squatter2!.token)).toBeNull();
    expect(await login({ email: 'pat@example.com', password: 'password123' })).toBeNull();
    const stored = await repo.findUserById(existing.id);
    expect(stored?.passwordHash).toBeNull();
    expect(stored?.emailVerifiedAt).toBeInstanceOf(Date);
    // The new Google session is the one that works.
    expect(await verifySession(result.token)).toMatchObject({ id: existing.id });
  });

  it('a passwordless row (an invite) is signed into, not duplicated', async () => {
    const invite = await repo.createUser({
      email: 'invited@example.com',
      name: null,
      passwordHash: null,
      role: 'staff',
    });
    const result = await signInWithGoogle(identity('invited@example.com'));
    expect(result.user.id).toBe(invite.id);
  });
});

describe('D16 cleanup order (an unverified account)', () => {
  it('removes the password BEFORE ending the sessions, so no password login slips in between', async () => {
    const existing = await passwordUser('pat@example.com', false);
    const calls: string[] = [];
    const setPw = repo.setPasswordHash.bind(repo);
    const delSessions = repo.deleteSessionsForUser.bind(repo);
    repo.setPasswordHash = async (id, hash) => {
      calls.push('setPasswordHash');
      return setPw(id, hash);
    };
    repo.deleteSessionsForUser = async (id) => {
      calls.push('deleteSessionsForUser');
      return delSessions(id);
    };
    await signInWithGoogle(identity('pat@example.com'));
    expect(calls.indexOf('setPasswordHash')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('setPasswordHash')).toBeLessThan(calls.indexOf('deleteSessionsForUser'));
    expect((await repo.findUserById(existing.id))?.passwordHash).toBeNull();
  });

  it('a password login already checking when the password is removed gets no session', async () => {
    const existing = await passwordUser('pat@example.com', false);
    // Remove the password on the next turn after login has read the account, which lands
    // while its password check (scrypt, tens of ms) is still running.
    const find = repo.findUserByEmail.bind(repo);
    let removed: Promise<void> | undefined;
    repo.findUserByEmail = async (email) => {
      const found = await find(email);
      removed = new Promise((done) =>
        setImmediate(() => void repo.setPasswordHash(existing.id, null).then(done)),
      );
      return found;
    };
    const result = await login({ email: 'pat@example.com', password: 'password123' });
    await removed;
    expect(removed).toBeDefined();
    expect(result).toBeNull();
  });
});

describe('signInWithGoogle: refuses', () => {
  it('an unverified Google email, and creates nothing', async () => {
    await expect(
      signInWithGoogle(identity('pat@example.com', { email_verified: false })),
    ).rejects.toMatchObject({ code: 'sign_in_failed' });
    expect(await repo.findUserByEmail('pat@example.com')).toBeNull();
  });

  it('an unverified Google email never touches an existing account', async () => {
    const existing = await passwordUser('pat@example.com', false);
    const session = await login({ email: 'pat@example.com', password: 'password123' });
    await expect(
      signInWithGoogle(identity('pat@example.com', { email_verified: false })),
    ).rejects.toBeInstanceOf(GoogleSignInError);
    expect(await verifySession(session!.token)).not.toBeNull();
    expect((await repo.findUserById(existing.id))?.passwordHash).not.toBeNull();
  });

  it('an identity without a sub or an email', async () => {
    await expect(signInWithGoogle(identity('pat@example.com', { sub: ' ' }))).rejects.toMatchObject(
      {
        code: 'sign_in_failed',
      },
    );
    await expect(signInWithGoogle(identity(''))).rejects.toMatchObject({
      code: 'sign_in_failed',
    });
  });
});

describe('the builder is owner (D9)', () => {
  it('FDEV_OWNER_EMAIL signs in as owner, matched without regard to case', async () => {
    const result = await signInWithGoogle(identity('Builder@ACME.com'));
    expect(result.user.role).toBe('owner');
  });

  it('FDEV_OWNER_GOOGLE_EMAIL signs in as owner too', async () => {
    const result = await signInWithGoogle(identity(BUILDER_GOOGLE));
    expect(result.user.role).toBe('owner');
  });

  it('a stranger who signs in before the builder is staff, and the builder is still owner', async () => {
    const stranger = await signInWithGoogle(identity('stranger@example.com'));
    const builder = await signInWithGoogle(identity(BUILDER));
    expect(stranger.user.role).toBe('staff');
    expect(builder.user.role).toBe('owner');
  });

  it("an existing staff account with the builder's email becomes owner at Google sign-in", async () => {
    const existing = await passwordUser(BUILDER, true, 'staff');
    const result = await signInWithGoogle(identity(BUILDER));
    expect(result.user).toMatchObject({ id: existing.id, role: 'owner' });
    expect((await repo.findUserById(existing.id))?.role).toBe('owner');
  });

  it("a stranger who registers with the builder's address is staff, even with a session", async () => {
    const squatter = await register({ email: BUILDER, password: 'password123' });
    expect(squatter.user.role).toBe('staff');
    expect(await verifySession(squatter.token)).toMatchObject({ role: 'staff' });
  });

  it("the builder's Google sign-in then ends that account's sessions, removes its password and makes it owner", async () => {
    const squatter = await register({ email: BUILDER, password: 'password123' });

    const builder = await signInWithGoogle(identity(BUILDER));

    expect(builder.user).toMatchObject({ id: squatter.user.id, role: 'owner' });
    expect(await verifySession(squatter.token)).toBeNull();
    expect(await login({ email: BUILDER, password: 'password123' })).toBeNull();
    expect(await verifySession(builder.token)).toMatchObject({ role: 'owner' });
  });

  it("a password account with the builder's address becomes owner once a verify-email link proves it", async () => {
    const account = await register({ email: BUILDER, password: 'password123' });
    const token = await issueAuthToken(account.user.id, 'email_verify');
    expect(await verifyEmailToken(token!)).toBe(true);
    expect((await repo.findUserById(account.user.id))?.role).toBe('owner');
  });

  it("a password account with the builder's address becomes owner once a password reset proves it", async () => {
    const account = await register({ email: BUILDER, password: 'password123' });
    const token = await issueAuthToken(account.user.id, 'password_reset');
    const reset = await resetPassword({ token: token!, password: 'brand-new-pass' });
    expect(reset?.user.role).toBe('owner');
  });

  it('with Google sign-in on, a password sign-up from anyone else stays staff after it is verified', async () => {
    const account = await register({ email: 'first@example.com', password: 'password123' });
    expect(account.user.role).toBe('staff');
    const token = await issueAuthToken(account.user.id, 'email_verify');
    await verifyEmailToken(token!);
    expect((await repo.findUserById(account.user.id))?.role).toBe('staff');
  });

  it("with Google sign-in off, FDEV_OWNER_EMAIL alone changes nothing: today's first-user rule", async () => {
    googleOff();
    env.FDEV_OWNER_EMAIL = BUILDER; // publish already sets this for apps without Google sign-in
    expect(isOwnerEmail(BUILDER)).toBe(false);
    const first = await register({ email: 'first@example.com', password: 'password123' });
    const builder = await register({ email: BUILDER, password: 'password123' });
    expect(first.user.role).toBe('owner');
    expect(builder.user.role).toBe('staff');
  });

  it('any one FDEV_AUTH_* value missing counts as Google sign-in off', async () => {
    env.FDEV_AUTH_APP_SECRET = '';
    expect(isOwnerEmail(BUILDER)).toBe(false);
  });
});

describe('invite-only (D15, MD-0006)', () => {
  beforeEach(async () => {
    await setSignInAccess('invite_only');
  });

  it('an address with no row is refused, and nothing is created or linked', async () => {
    const id = identity('stranger@example.com');
    const err = await signInWithGoogle(id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleSignInError);
    expect((err as GoogleSignInError).code).toBe('invite_required');
    expect((err as Error).message).toBe('invite_required'); // never carries the email
    expect(await repo.findUserByEmail('stranger@example.com')).toBeNull();
    expect(await repo.findUserByIdentity('google', id.sub)).toBeNull();
  });

  it('an invite (a passwordless row) signs in: same user, linked, verified, staff', async () => {
    const invite = await createInvite('Invited@Example.com ');
    expect(invite.passwordHash).toBeNull();
    const id = identity('invited@example.com');
    const result = await signInWithGoogle(id);
    expect(result.user.id).toBe(invite.id);
    expect(result.user.role).toBe('staff');
    expect((await repo.findUserByIdentity('google', id.sub))?.id).toBe(invite.id);
    expect((await repo.findUserById(invite.id))?.emailVerifiedAt).not.toBeNull();
    expect(await verifySession(result.token)).not.toBeNull();
    // and the next sign-in goes through the link
    expect((await signInWithGoogle(id)).user.id).toBe(invite.id);
  });

  it('an invite matches whatever case Google sends the address in', async () => {
    const invite = await createInvite('pat@example.com');
    const result = await signInWithGoogle(identity('PAT@Example.COM'));
    expect(result.user.id).toBe(invite.id);
  });

  it('an existing email + password account still signs in (it has a row)', async () => {
    const existing = await passwordUser('member@example.com', true);
    const result = await signInWithGoogle(identity('member@example.com'));
    expect(result.user.id).toBe(existing.id);
  });

  it('a member who signed in before the switch still signs in after it', async () => {
    await setSignInAccess('anyone');
    const id = identity('early@example.com');
    const first = await signInWithGoogle(id);
    await setSignInAccess('invite_only');
    expect((await signInWithGoogle(id)).user.id).toBe(first.user.id);
  });

  it("the builder's own addresses always get in, as owner, with no row", async () => {
    const one = await signInWithGoogle(identity(BUILDER));
    expect(one.user.role).toBe('owner');
    const two = await signInWithGoogle(identity(BUILDER_GOOGLE.toUpperCase()));
    expect(two.user.role).toBe('owner');
  });

  it('switching back to anyone lets a stranger in again', async () => {
    await setSignInAccess('anyone');
    const result = await signInWithGoogle(identity('stranger@example.com'));
    expect(result.user.role).toBe('staff');
  });

  it('an invite does not weaken D16: an unproven row still loses its sessions', async () => {
    const invite = await createInvite('pat@example.com');
    await repo.setPasswordHash(invite.id, await hashPassword('password123'));
    const session = await login({ email: 'pat@example.com', password: 'password123' });
    await signInWithGoogle(identity('pat@example.com'));
    expect(await verifySession(session!.token)).toBeNull();
    expect((await repo.findUserById(invite.id))?.passwordHash).toBeNull();
  });
});
