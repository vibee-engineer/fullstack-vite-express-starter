/**
 * passwordReset.test.ts (routes) — forgot-password and reset-password end to end
 * through Express: the codes 202 / 400 / 410 / 200, the per-IP limiter, and a
 * forged Host header.
 */

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../app';
import { env } from '../../env';
import { authLimiter, emailSendLimiter } from '../../middleware/rate-limit';
import { createMemoryAuthRepository, setAuthRepository } from '../../repositories/authRepository';
import { setEmailSender, type EmailMessage } from '../../services/email';

const app = createApp();
let sent: EmailMessage[];

const IPS = ['::ffff:127.0.0.1', '127.0.0.1'];

beforeEach(async () => {
  setAuthRepository(createMemoryAuthRepository());
  sent = [];
  setEmailSender({
    async send(m) {
      sent.push(m);
      return {};
    },
  });
  env.APP_URL = 'https://app.acme.test';
  for (const ip of IPS) {
    await emailSendLimiter.resetKey(ip);
    await authLimiter.resetKey(ip);
  }
});
afterEach(() => {
  setAuthRepository(null);
  setEmailSender(null);
  env.APP_URL = undefined;
});

const tokenOf = (m?: EmailMessage) =>
  decodeURIComponent(/#token=([^\s]+)/.exec(m?.text ?? '')?.[1] ?? '');

async function signUp(email = 'owner@acme.com') {
  await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'old-password-1' })
    .expect(201);
}

describe('POST /api/auth/forgot-password', () => {
  it('answers the SAME 202 body for a known and an unknown address', async () => {
    await signUp();
    const known = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'owner@acme.com' });
    expect(sent).toHaveLength(1); // positive control: the known one sent
    const unknown = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody@acme.com' });
    expect(sent).toHaveLength(1); // ...the unknown one did not
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
  });

  it('400s a malformed address', async () => {
    const res = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'nope' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION');
  });

  it('a forged Host header does not reach the link (APP_URL does)', async () => {
    await signUp();
    await request(app)
      .post('/api/auth/forgot-password')
      .set('Host', 'evil.example')
      .set('X-Forwarded-Host', 'evil.example')
      .send({ email: 'owner@acme.com' })
      .expect(202);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain('https://app.acme.test/reset-password#token=');
    expect(sent[0]?.text).not.toContain('evil.example');
    expect(sent[0]?.html).not.toContain('evil.example');
  });

  it(`the ${env.EMAIL_RATE_LIMIT + 1}th request from one IP is 429 even though every answer is 202`, async () => {
    for (let i = 0; i < env.EMAIL_RATE_LIMIT; i += 1) {
      await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: `u${i}@acme.com` })
        .expect(202);
    }
    const res = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'u@acme.com' })
      .expect(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('the per-address cooldown: five quick requests for one address send one email', async () => {
    await signUp();
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'owner@acme.com' })
        .expect(202);
    }
    expect(sent).toHaveLength(1);
  });
});

describe('POST /api/auth/reset-password', () => {
  async function link() {
    await signUp();
    await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'owner@acme.com' })
      .expect(202);
    return tokenOf(sent[0]);
  }

  it('200s with the user and a session cookie, then the new password logs in and the link is dead', async () => {
    const token = await link();
    const res = await request(app)
      .post('/api/auth/reset-password')
      .send({ token, password: 'brand-new-pass' })
      .expect(200);
    expect(res.body.user.email).toBe('owner@acme.com');
    expect(String(res.headers['set-cookie'])).toMatch(/session=/);
    await request(app)
      .post('/api/auth/login')
      .send({ email: 'owner@acme.com', password: 'brand-new-pass' })
      .expect(200);
    const again = await request(app)
      .post('/api/auth/reset-password')
      .send({ token, password: 'other-new-pass' })
      .expect(410);
    expect(again.body.error.code).toBe('RESET_LINK_INVALID');
  });

  it('410s an unknown token and 400s a short password', async () => {
    const bad = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: 'q'.repeat(43), password: 'brand-new-pass' })
      .expect(410);
    expect(bad.body.error.code).toBe('RESET_LINK_INVALID');
    const short = await request(app)
      .post('/api/auth/reset-password')
      .send({ token: 'q'.repeat(43), password: 'short' })
      .expect(400);
    expect(short.body.error.code).toBe('VALIDATION');
  });

  it('signs the old session out everywhere', async () => {
    const agent = request.agent(app);
    await agent
      .post('/api/auth/register')
      .send({ email: 'owner@acme.com', password: 'old-password-1' })
      .expect(201);
    await agent.get('/api/auth/me').expect(200);
    await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'owner@acme.com' })
      .expect(202);
    await request(app)
      .post('/api/auth/reset-password')
      .send({ token: tokenOf(sent[0]), password: 'brand-new-pass' })
      .expect(200);
    await agent.get('/api/auth/me').expect(401);
  });

  it(`the ${env.AUTH_RATE_LIMIT + 1}th wrong token is 429 (a token cannot be guessed)`, async () => {
    for (let i = 0; i < env.AUTH_RATE_LIMIT; i += 1) {
      await request(app)
        .post('/api/auth/reset-password')
        .send({ token: 'g'.repeat(43), password: 'brand-new-pass' })
        .expect(410);
    }
    await request(app)
      .post('/api/auth/reset-password')
      .send({ token: 'g'.repeat(43), password: 'brand-new-pass' })
      .expect(429);
  });
});
