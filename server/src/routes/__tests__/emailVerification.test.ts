/**
 * emailVerification.test.ts — the DORMANT verify flow (AUTH_REQUIRE_VERIFIED_EMAIL).
 *
 * Off (default): register sends no email and login is never gated.
 * On: register mails a link and starts no session; login answers 403
 * EMAIL_NOT_VERIFIED for a right password; the link confirms the address.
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
  for (const ip of ['::ffff:127.0.0.1', '127.0.0.1']) {
    await emailSendLimiter.resetKey(ip);
    await authLimiter.resetKey(ip);
  }
});
afterEach(() => {
  setAuthRepository(null);
  setEmailSender(null);
  env.APP_URL = undefined;
  env.AUTH_REQUIRE_VERIFIED_EMAIL = undefined;
});

const tokenOf = (m?: EmailMessage) =>
  decodeURIComponent(/#token=([^\s]+)/.exec(m?.text ?? '')?.[1] ?? '');
const creds = { email: 'owner@acme.com', password: 'old-password-1' };

describe('flag OFF (the default): dormant', () => {
  it('register sends no email, starts a session, and login is never gated', async () => {
    const res = await request(app).post('/api/auth/register').send(creds).expect(201);
    expect(String(res.headers['set-cookie'])).toMatch(/session=/); // positive control: register worked
    expect(res.body.verificationRequired).toBeUndefined();
    expect(sent).toHaveLength(0);
    await request(app).post('/api/auth/login').send(creds).expect(200);
  });
});

describe('flag ON', () => {
  beforeEach(() => {
    env.AUTH_REQUIRE_VERIFIED_EMAIL = '1';
  });

  it('register mails the link, answers verificationRequired, and sets NO session cookie', async () => {
    const res = await request(app).post('/api/auth/register').send(creds).expect(201);
    expect(res.body.verificationRequired).toBe(true);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toContain('https://app.acme.test/verify-email#token=');
  });

  it('a right password on an unconfirmed address is 403 EMAIL_NOT_VERIFIED; a wrong one is still 401', async () => {
    await request(app).post('/api/auth/register').send(creds).expect(201);
    const blocked = await request(app).post('/api/auth/login').send(creds).expect(403);
    expect(blocked.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(blocked.headers['set-cookie']).toBeUndefined();
    const wrong = await request(app)
      .post('/api/auth/login')
      .send({ ...creds, password: 'nope-nope-1' })
      .expect(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('the link confirms the address once; then login works and the link is dead', async () => {
    await request(app).post('/api/auth/register').send(creds).expect(201);
    const token = tokenOf(sent[0]);
    await request(app).post('/api/auth/verify-email').send({ token }).expect(200);
    await request(app).post('/api/auth/login').send(creds).expect(200);
    const again = await request(app).post('/api/auth/verify-email').send({ token }).expect(410);
    expect(again.body.error.code).toBe('VERIFY_LINK_INVALID');
  });

  it('a reset-password token cannot confirm an address (purposes are separate)', async () => {
    await request(app).post('/api/auth/register').send(creds).expect(201);
    await request(app).post('/api/auth/forgot-password').send({ email: creds.email }).expect(202);
    const resetMail = sent[sent.length - 1];
    expect(resetMail?.subject).toMatch(/Reset your password/);
    await request(app)
      .post('/api/auth/verify-email')
      .send({ token: tokenOf(resetMail) })
      .expect(410);
  });

  it('resend-verification answers the same 202 for an unknown address and nothing is sent for it', async () => {
    await request(app).post('/api/auth/register').send(creds).expect(201);
    const known = await request(app)
      .post('/api/auth/resend-verification')
      .send({ email: creds.email })
      .expect(202);
    expect(sent).toHaveLength(1); // the cooldown: register just sent one
    const unknown = await request(app)
      .post('/api/auth/resend-verification')
      .send({ email: 'nobody@acme.com' })
      .expect(202);
    expect(unknown.body).toEqual(known.body);
    expect(sent).toHaveLength(1);
  });

  it('an already-confirmed address gets no resend', async () => {
    await request(app).post('/api/auth/register').send(creds).expect(201);
    await request(app)
      .post('/api/auth/verify-email')
      .send({ token: tokenOf(sent[0]) })
      .expect(200);
    sent.length = 0;
    await request(app)
      .post('/api/auth/resend-verification')
      .send({ email: creds.email })
      .expect(202);
    expect(sent).toHaveLength(0);
  });
});
