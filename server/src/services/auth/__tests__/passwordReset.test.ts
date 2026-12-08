/**
 * passwordReset.test.ts — the reset service against the in-memory repository.
 *
 * Every refusal first asserts the positive signal (the email WAS sent, the
 * token DID work once), so a test that stops exercising the path fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../env';
import { logger } from '../../../logger';
import {
  createMemoryAuthRepository,
  setAuthRepository,
  type AuthRepository,
} from '../../../repositories/authRepository';
import { setEmailSender, type EmailMessage } from '../../email';
import { publicBaseUrl } from '../appUrl';
import { login, register, verifySession } from '../index';
import { hashToken } from '../password';
import { requestPasswordReset, resetPassword } from '../passwordReset';
import { COOLDOWN_MS, MAX_PER_HOUR, TOKEN_TTL_MS } from '../tokens';

let repo: AuthRepository;
let sent: EmailMessage[];

const tokenOf = (m: EmailMessage | undefined): string => {
  const hit = /#token=([A-Za-z0-9_%-]+)/.exec(m?.text ?? '');
  if (!hit?.[1]) throw new Error('no reset link in the email');
  return decodeURIComponent(hit[1]);
};

beforeEach(() => {
  repo = createMemoryAuthRepository();
  setAuthRepository(repo);
  sent = [];
  setEmailSender({
    async send(m) {
      sent.push(m);
      return {};
    },
  });
  env.APP_URL = 'https://app.acme.test';
});

afterEach(() => {
  setAuthRepository(null);
  setEmailSender(null);
  env.APP_URL = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function account(email = 'owner@acme.com', password = 'old-password-1') {
  return register({ email, password });
}

describe('requestPasswordReset', () => {
  it('emails a link to a known address, with the token in the #fragment of APP_URL', async () => {
    await account();
    await requestPasswordReset('Owner@Acme.com ');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('owner@acme.com');
    const link = /https?:\/\/\S+/.exec(sent[0]?.text ?? '')?.[0] ?? '';
    expect(link.startsWith('https://app.acme.test/reset-password#token=')).toBe(true);
    expect(link).not.toContain('?token=');
    expect(sent[0]?.html).toContain('https://app.acme.test/reset-password#token=');
  });

  it('sends nothing for an unknown address and does not throw (no enumeration)', async () => {
    await account();
    await requestPasswordReset('owner@acme.com');
    expect(sent).toHaveLength(1); // positive control: the path sends
    sent.length = 0;
    await expect(requestPasswordReset('nobody@acme.com')).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it('stores only the sha256 of the token, never the token', async () => {
    const u = await account();
    await requestPasswordReset('owner@acme.com');
    const token = tokenOf(sent[0]);
    // The raw token is not a stored hash; its sha256 is what is stored.
    expect(await repo.consumeAuthToken(token, 'password_reset', new Date())).toBeNull();
    expect(await repo.consumeAuthToken(hashToken(token), 'password_reset', new Date())).toEqual({
      userId: u.user.id,
    });
  });

  it('a second request inside the cooldown sends nothing; after it, a new link replaces the old', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    await account();
    await requestPasswordReset('owner@acme.com');
    await requestPasswordReset('owner@acme.com');
    expect(sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + COOLDOWN_MS + 1000);
    await requestPasswordReset('owner@acme.com');
    expect(sent).toHaveLength(2);
    // The first link no longer works: a new request invalidated it.
    expect(await resetPassword({ token: tokenOf(sent[0]), password: 'new-password-1' })).toBeNull();
    expect(
      await resetPassword({ token: tokenOf(sent[1]), password: 'new-password-1' }),
    ).not.toBeNull();
  });

  it('8 concurrent requests for one address send exactly one email, and the winner link works', async () => {
    await account();
    await Promise.all(Array.from({ length: 8 }, () => requestPasswordReset('owner@acme.com')));
    expect(sent).toHaveLength(1);
    expect(
      await resetPassword({ token: tokenOf(sent[0]), password: 'new-password-1' }),
    ).not.toBeNull();
  });

  it('a throttled request leaves no row: it cannot extend the cooldown or kill the owner link', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const u = await account();
    await requestPasswordReset('owner@acme.com');
    for (let i = 0; i < 4; i += 1) await requestPasswordReset('owner@acme.com');
    expect(sent).toHaveLength(1); // positive control: the first one sent
    const rows = await repo.listAuthTokensSince(u.user.id, 'password_reset', new Date(0));
    expect(rows).toHaveLength(1);
    // the one real link was not invalidated by the throttled requests
    expect(
      await resetPassword({ token: tokenOf(sent[0]), password: 'new-password-1' }),
    ).not.toBeNull();
  });

  it(`stops after ${MAX_PER_HOUR} sends in an hour`, async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    await account();
    for (let i = 0; i < MAX_PER_HOUR + 3; i += 1) {
      await requestPasswordReset('owner@acme.com');
      vi.setSystemTime(Date.now() + COOLDOWN_MS + 1000);
    }
    expect(sent).toHaveLength(MAX_PER_HOUR);
  });

  it('with no APP_URL the base is ALLOWED_ORIGIN (configuration only, never a request header)', async () => {
    await account();
    env.APP_URL = undefined;
    await requestPasswordReset('owner@acme.com');
    expect(sent[0]?.text).toContain(`${new URL(env.ALLOWED_ORIGIN).origin}/reset-password#token=`);
  });

  it('in production a localhost base sends nothing and logs an error', async () => {
    await account();
    const err = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    env.APP_URL = undefined; // falls back to ALLOWED_ORIGIN (localhost)
    const prev = env.NODE_ENV;
    env.NODE_ENV = 'production';
    try {
      expect(publicBaseUrl()).toBeNull();
      await requestPasswordReset('owner@acme.com');
    } finally {
      env.NODE_ENV = prev;
    }
    expect(sent).toHaveLength(0);
    expect(err).toHaveBeenCalled();
    // positive control: the same request outside production does send
    await requestPasswordReset('owner@acme.com');
    expect(sent).toHaveLength(1);
  });

  it('a bad APP_URL falls through to ALLOWED_ORIGIN instead of throwing', async () => {
    env.APP_URL = 'not a url';
    expect(publicBaseUrl()).toBe(new URL(env.ALLOWED_ORIGIN).origin);
  });

  it('survives a provider failure: still resolves (the route answers the same 202)', async () => {
    await account();
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    setEmailSender({ send: () => Promise.reject(new Error('provider down')) });
    await expect(requestPasswordReset('owner@acme.com')).resolves.toBeUndefined();
  });
});

describe('resetPassword', () => {
  async function requested() {
    const u = await account();
    await requestPasswordReset('owner@acme.com');
    return { u, token: tokenOf(sent[0]) };
  }

  it('sets the new password, starts a session, and the old password stops working', async () => {
    const { token } = await requested();
    const result = await resetPassword({ token, password: 'brand-new-pass' });
    expect(result).not.toBeNull();
    expect(result?.user.email).toBe('owner@acme.com');
    expect(await verifySession(result?.token ?? '')).not.toBeNull();
    expect(await login({ email: 'owner@acme.com', password: 'brand-new-pass' })).not.toBeNull();
    expect(await login({ email: 'owner@acme.com', password: 'old-password-1' })).toBeNull();
  });

  it('mails "your password was changed" to the address after a reset, with no link', async () => {
    await account();
    await requestPasswordReset('owner@acme.com');
    expect(sent).toHaveLength(1); // the reset link
    await resetPassword({ token: tokenOf(sent[0]), password: 'new-password-1' });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.to).toBe('owner@acme.com');
    expect(sent[1]?.subject).toMatch(/was changed/);
    expect(sent[1]?.text).not.toMatch(/https?:\/\//);
    // a refused spend sends nothing more
    await resetPassword({ token: tokenOf(sent[0]), password: 'another-pass-1' });
    expect(sent).toHaveLength(2);
  });

  it('a failing provider on the changed-email never undoes the reset', async () => {
    await account();
    await requestPasswordReset('owner@acme.com');
    const token = tokenOf(sent[0]);
    setEmailSender({
      async send() {
        throw new Error('provider down');
      },
    });
    expect(await resetPassword({ token, password: 'new-password-1' })).not.toBeNull();
  });

  it('is single use: the second spend is refused', async () => {
    const { token } = await requested();
    expect(await resetPassword({ token, password: 'brand-new-pass' })).not.toBeNull();
    expect(await resetPassword({ token, password: 'another-pass-2' })).toBeNull();
  });

  it('accepts a token just inside the 60 minutes and refuses it just after', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const { token } = await requested();
    vi.setSystemTime(Date.now() + TOKEN_TTL_MS.password_reset - 1000);
    expect(await resetPassword({ token, password: 'brand-new-pass' })).not.toBeNull();

    // a second account whose token is spent one second late
    vi.setSystemTime(new Date('2030-02-01T00:00:00Z'));
    await account('late@acme.com');
    await requestPasswordReset('late@acme.com');
    const late = tokenOf(sent[sent.length - 1]);
    vi.setSystemTime(Date.now() + TOKEN_TTL_MS.password_reset + 1000);
    expect(await resetPassword({ token: late, password: 'brand-new-pass' })).toBeNull();
  });

  it('revokes EVERY existing session, then issues exactly one new one', async () => {
    const { u, token } = await requested();
    const s2 = await login({ email: 'owner@acme.com', password: 'old-password-1' });
    expect(await verifySession(u.token)).not.toBeNull();
    expect(await verifySession(s2?.token ?? '')).not.toBeNull();
    const result = await resetPassword({ token, password: 'brand-new-pass' });
    expect(await verifySession(u.token)).toBeNull();
    expect(await verifySession(s2?.token ?? '')).toBeNull();
    expect(await verifySession(result?.token ?? '')).not.toBeNull();
  });

  it('applies the same password rules as register (the shared schema)', async () => {
    const { ResetPasswordSchema } = await import('@shared/schemas/auth');
    expect(
      ResetPasswordSchema.safeParse({ token: 'x'.repeat(40), password: 'short' }).success,
    ).toBe(false);
    expect(
      ResetPasswordSchema.safeParse({ token: 'x'.repeat(40), password: 'long-enough-1' }).success,
    ).toBe(true);
  });

  it('refuses an unknown token and a token of another purpose', async () => {
    const { u } = await requested();
    expect(await resetPassword({ token: 'z'.repeat(43), password: 'brand-new-pass' })).toBeNull();
    // a verification-purpose token cannot reset a password
    await repo.createAuthToken({
      tokenHash: hashToken('v'.repeat(43)),
      userId: u.user.id,
      purpose: 'email_verify',
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await resetPassword({ token: 'v'.repeat(43), password: 'brand-new-pass' })).toBeNull();
  });

  it('a successful reset also kills any other outstanding reset token', async () => {
    const { u, token } = await requested();
    await repo.createAuthToken({
      tokenHash: hashToken('o'.repeat(43)),
      userId: u.user.id,
      purpose: 'password_reset',
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await resetPassword({ token, password: 'brand-new-pass' })).not.toBeNull();
    expect(await resetPassword({ token: 'o'.repeat(43), password: 'third-pass-123' })).toBeNull();
  });

  it('marks the address verified (a reset proves the mailbox)', async () => {
    const { u, token } = await requested();
    expect((await repo.findUserById(u.user.id))?.emailVerifiedAt).toBeNull();
    await resetPassword({ token, password: 'brand-new-pass' });
    expect((await repo.findUserById(u.user.id))?.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('lets a passwordless (invited) user set their first password', async () => {
    const invited = await repo.createUser({
      email: 'invited@acme.com',
      name: null,
      passwordHash: 'placeholder',
      role: 'staff',
    });
    await repo.setPasswordHash(invited.id, '');
    await requestPasswordReset('invited@acme.com');
    const result = await resetPassword({ token: tokenOf(sent[0]), password: 'first-password-1' });
    expect(result?.user.email).toBe('invited@acme.com');
    expect(await login({ email: 'invited@acme.com', password: 'first-password-1' })).not.toBeNull();
  });
});

describe('the log driver and the reset link', () => {
  it('outside production the link is readable in the log; in production it never is', async () => {
    setEmailSender(null); // the real factory: env.EMAIL_DRIVER is log under test
    const lines: string[] = [];
    vi.spyOn(logger, 'info').mockImplementation(((o: unknown) => {
      lines.push(JSON.stringify(o));
    }) as never);
    await account();
    await requestPasswordReset('owner@acme.com');
    expect(lines.join('\n')).toContain('/reset-password#token=');

    lines.length = 0;
    setEmailSender(null);
    const prev = env.NODE_ENV;
    env.NODE_ENV = 'production';
    try {
      await register({ email: 'second@acme.com', password: 'old-password-1' });
      await requestPasswordReset('second@acme.com');
    } finally {
      env.NODE_ENV = prev;
    }
    expect(lines.length).toBeGreaterThan(0); // positive control: it logged the send
    expect(lines.join('\n')).not.toContain('#token=');
  });
});
