/**
 * inviteOnly.test.ts (routes) — D15 / MD-0006 through Express: who may change
 * the sign-in access setting and invite people, and that invite-only cannot be
 * walked around with the password form. In-memory repository; Google sign-in is
 * switched on with env, as Founding Dev does for an app.
 */

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../app';
import { env } from '../../env';
import { TEST_APP_ID } from '../../__tests__/brokerApp';
import { authLimiter, emailSendLimiter } from '../../middleware/rate-limit';
import {
  createMemoryAuthRepository,
  setAuthRepository,
  type AuthRepository,
} from '../../repositories/authRepository';
import { setEmailSender, type EmailMessage } from '../../services/email';
import { signInWithGoogle } from '../../services/auth/googleLink';
import { hashPassword } from '../../services/auth/password';

const app = createApp();
let repo: AuthRepository;
let sent: EmailMessage[];

const BUILDER = 'builder@acme.com';
const PASSWORD = 'correct-horse-1';
const IPS = ['::ffff:127.0.0.1', '127.0.0.1'];

async function agentFor(email: string, role: 'owner' | 'staff') {
  await repo.createUser({ email, name: null, passwordHash: await hashPassword(PASSWORD), role });
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email, password: PASSWORD }).expect(200);
  return agent;
}

beforeEach(async () => {
  repo = createMemoryAuthRepository();
  setAuthRepository(repo);
  sent = [];
  setEmailSender({
    async send(m) {
      sent.push(m);
      return {};
    },
  });
  env.FDEV_AUTH_URL = 'https://api.example.test';
  env.FDEV_AUTH_APP_ID = TEST_APP_ID;
  env.FDEV_AUTH_APP_SECRET = 'test-secret';
  env.FDEV_OWNER_EMAIL = BUILDER;
  env.APP_URL = 'https://app.acme.test';
  for (const ip of IPS) {
    await authLimiter.resetKey(ip);
    await emailSendLimiter.resetKey(ip);
  }
});
afterEach(() => {
  setAuthRepository(null);
  setEmailSender(null);
  env.FDEV_AUTH_URL = undefined;
  env.FDEV_AUTH_APP_ID = undefined;
  env.FDEV_AUTH_APP_SECRET = undefined;
  env.FDEV_OWNER_EMAIL = undefined;
  env.APP_URL = undefined;
});

describe('the owner-only endpoints', () => {
  const calls = [
    ['GET /api/auth/access', (r: request.Agent) => r.get('/api/auth/access')],
    [
      'PUT /api/auth/access',
      (r: request.Agent) => r.put('/api/auth/access').send({ access: 'invite_only' }),
    ],
    [
      'POST /api/auth/invites',
      (r: request.Agent) => r.post('/api/auth/invites').send({ email: 'pat@example.com' }),
    ],
  ] as const;

  it.each(calls)('%s: 401 when signed out', async (_name, call) => {
    await call(request.agent(app)).expect(401);
  });

  it.each(calls)('%s: 403 for staff, and nothing changes', async (_name, call) => {
    const staff = await agentFor('staff@acme.com', 'staff');
    const res = await call(staff).expect(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(await repo.getSetting('signInAccess')).toBeNull();
    expect(await repo.findUserByEmail('pat@example.com')).toBeNull();
  });

  it('the owner reads the default, changes it, and reads it back', async () => {
    const owner = await agentFor(BUILDER, 'owner');
    expect((await owner.get('/api/auth/access').expect(200)).body).toEqual({ access: 'anyone' });
    expect(
      (await owner.put('/api/auth/access').send({ access: 'invite_only' }).expect(200)).body,
    ).toEqual({ access: 'invite_only' });
    expect((await owner.get('/api/auth/access').expect(200)).body).toEqual({
      access: 'invite_only',
    });
    await owner.put('/api/auth/access').send({ access: 'anyone' }).expect(200);
    expect((await owner.get('/api/auth/access').expect(200)).body).toEqual({ access: 'anyone' });
  });

  it('refuses a value that is not a known access', async () => {
    const owner = await agentFor(BUILDER, 'owner');
    await owner.put('/api/auth/access').send({ access: 'everyone' }).expect(400);
    await owner.put('/api/auth/access').send({}).expect(400);
    expect(await repo.getSetting('signInAccess')).toBeNull();
  });

  it('POST /invites makes a passwordless staff row; a second invite or an account is a 409', async () => {
    const owner = await agentFor(BUILDER, 'owner');
    const res = await owner
      .post('/api/auth/invites')
      .send({ email: ' Pat@Example.com ' })
      .expect(201);
    expect(res.body).toEqual({ invite: { email: 'pat@example.com' } });
    expect(await repo.findUserByEmail('pat@example.com')).toMatchObject({
      role: 'staff',
      passwordHash: null,
    });

    const again = await owner
      .post('/api/auth/invites')
      .send({ email: 'pat@example.com' })
      .expect(409);
    expect(again.body.error.code).toBe('EMAIL_TAKEN');
    await owner.post('/api/auth/invites').send({ email: BUILDER }).expect(409);
    await owner.post('/api/auth/invites').send({ email: 'not-an-email' }).expect(400);
  });
});

describe('invite-only cannot be walked around with the password form', () => {
  const register = (email: string) =>
    request(app).post('/api/auth/register').send({ email, password: PASSWORD });

  it('a stranger registering is refused 403 INVITE_REQUIRED and no row is made', async () => {
    await repo.setSetting('signInAccess', 'invite_only');
    const res = await register('stranger@example.com').expect(403);
    expect(res.body.error).toMatchObject({
      code: 'INVITE_REQUIRED',
      message: 'Ask the owner for an invite.',
    });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(await repo.findUserByEmail('stranger@example.com')).toBeNull();
  });

  it('an invited address cannot register either (it has a row): it uses Google or a reset email', async () => {
    await repo.setSetting('signInAccess', 'invite_only');
    const owner = await agentFor(BUILDER, 'owner');
    await owner.post('/api/auth/invites').send({ email: 'pat@example.com' }).expect(201);
    await register('pat@example.com').expect(403);
    expect((await repo.findUserByEmail('pat@example.com'))?.passwordHash).toBeNull();
  });

  it("the builder's address is refused too: a password form proves nothing, so a stranger cannot register as them", async () => {
    await repo.setSetting('signInAccess', 'invite_only');
    const res = await register(BUILDER).expect(403);
    expect(res.body.error.code).toBe('INVITE_REQUIRED');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(await repo.findUserByEmail(BUILDER)).toBeNull();

    // ...and the real builder then gets in through Google, proven, as owner.
    const session = await signInWithGoogle({
      sub: 'builder-sub',
      email: BUILDER,
      email_verified: true,
    });
    expect(session.user.role).toBe('owner');
  });

  it('anyone may register when access is anyone (the default)', async () => {
    await register('stranger@example.com').expect(201);
  });

  it('with Google sign-in off the setting does not lock a fresh app: the first owner can register', async () => {
    env.FDEV_AUTH_URL = undefined;
    await repo.setSetting('signInAccess', 'invite_only');
    const res = await register('first@acme.com').expect(201);
    expect(res.body.user.role).toBe('owner');
  });

  it('login of an existing account is unchanged under invite-only', async () => {
    await repo.setSetting('signInAccess', 'invite_only');
    await agentFor('member@acme.com', 'staff'); // asserts the 200 itself
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'member@acme.com', password: 'wrong-password' })
      .expect(401);
  });
});

describe('an invited person can set a first password by reset email', () => {
  it('invite -> forgot-password -> reset-password -> login', async () => {
    await repo.setSetting('signInAccess', 'invite_only');
    const owner = await agentFor(BUILDER, 'owner');
    await owner.post('/api/auth/invites').send({ email: 'pat@example.com' }).expect(201);

    // no password yet
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'pat@example.com', password: PASSWORD })
      .expect(401);

    await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'pat@example.com' })
      .expect(202);
    expect(sent).toHaveLength(1);
    const token = decodeURIComponent(/#token=([^\s]+)/.exec(sent[0]!.text ?? '')?.[1] ?? '');
    expect(token).not.toBe('');

    await request(app)
      .post('/api/auth/reset-password')
      .send({ token, password: 'a-new-password-1' })
      .expect(200);
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'pat@example.com', password: 'a-new-password-1' })
      .expect(200);
  });
});
