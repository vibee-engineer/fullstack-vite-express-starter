/**
 * access.test.ts — the sign-in access setting and invites (D15, MD-0006),
 * against the in-memory repository.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { env } from '../../../env';
import { TEST_APP_ID } from '../../../__tests__/brokerApp';
import {
  createMemoryAuthRepository,
  EmailTakenError,
  setAuthRepository,
  type AuthRepository,
} from '../../../repositories/authRepository';
import {
  createInvite,
  mayCreateAccount,
  setSignInAccess,
  SIGN_IN_ACCESS_DEFAULT,
  signInAccess,
} from '../access';

let repo: AuthRepository;

beforeEach(() => {
  repo = createMemoryAuthRepository();
  setAuthRepository(repo);
  // Owner addresses count only while Google sign-in is on (all three FDEV_AUTH_* set).
  env.FDEV_AUTH_URL = 'https://api.example.test';
  env.FDEV_AUTH_APP_ID = TEST_APP_ID;
  env.FDEV_AUTH_APP_SECRET = 'test-secret';
  env.FDEV_OWNER_EMAIL = 'builder@acme.com';
});
afterEach(() => {
  setAuthRepository(null);
  env.FDEV_AUTH_URL = undefined;
  env.FDEV_AUTH_APP_ID = undefined;
  env.FDEV_AUTH_APP_SECRET = undefined;
  env.FDEV_OWNER_EMAIL = undefined;
});

describe('signInAccess', () => {
  it('is the build-time default until the owner sets it', async () => {
    expect(await signInAccess()).toBe(SIGN_IN_ACCESS_DEFAULT);
  });

  it('is what the owner last set', async () => {
    await setSignInAccess('invite_only');
    expect(await signInAccess()).toBe('invite_only');
    await setSignInAccess('anyone');
    expect(await signInAccess()).toBe('anyone');
  });

  it('treats a stored value it does not know as the default, never an error', async () => {
    await repo.setSetting('signInAccess', 'members-only-ish');
    expect(await signInAccess()).toBe(SIGN_IN_ACCESS_DEFAULT);
  });
});

describe('mayCreateAccount', () => {
  const stranger = 'new@example.com';
  const builder = ' Builder@ACME.com';

  it('anyone may, by default, proven or not', async () => {
    await setSignInAccess('anyone');
    expect(await mayCreateAccount(stranger, { proven: true })).toBe(true);
    expect(await mayCreateAccount(stranger, { proven: false })).toBe(true);
  });

  it('invite-only refuses a stranger, proven or not', async () => {
    await setSignInAccess('invite_only');
    expect(await mayCreateAccount(stranger, { proven: true })).toBe(false);
    expect(await mayCreateAccount(stranger, { proven: false })).toBe(false);
  });

  it("invite-only lets the builder's address through only when it is proven", async () => {
    await setSignInAccess('invite_only');
    expect(await mayCreateAccount(builder, { proven: true })).toBe(true);
    expect(await mayCreateAccount(builder, { proven: false })).toBe(false);
  });

  it('is permissive while Google sign-in is off (a fresh app must get its first owner)', async () => {
    env.FDEV_AUTH_URL = undefined;
    await setSignInAccess('invite_only');
    expect(await mayCreateAccount(stranger, { proven: false })).toBe(true);
  });
});

describe('createInvite', () => {
  it('makes a staff row with no password and an unproven address, email normalised', async () => {
    const invite = await createInvite('  Pat@Example.COM ');
    expect(invite).toMatchObject({ email: 'pat@example.com', role: 'staff', passwordHash: null });
    expect(invite.emailVerifiedAt).toBeNull();
    expect((await repo.findUserByEmail('pat@example.com'))?.id).toBe(invite.id);
  });

  it('refuses an address that already has a row (account or invite)', async () => {
    await createInvite('pat@example.com');
    await expect(createInvite('PAT@example.com')).rejects.toBeInstanceOf(EmailTakenError);
    await repo.createUser({
      email: 'sam@example.com',
      name: null,
      passwordHash: 'x',
      role: 'staff',
    });
    await expect(createInvite('sam@example.com')).rejects.toBeInstanceOf(EmailTakenError);
  });

  it('cannot be signed into with a password', async () => {
    await createInvite('pat@example.com');
    const { login } = await import('../index');
    expect(await login({ email: 'pat@example.com', password: 'anything-at-all' })).toBeNull();
  });
});
