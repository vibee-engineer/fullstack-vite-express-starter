/**
 * reservedDomainGuard.test.ts — a real driver never mails a reserved domain,
 * and the log driver shows a body only outside production.
 */

import { describe, expect, it, vi } from 'vitest';

import type { JobLogger } from '../../jobs/scheduler';
import { LogEmailDriver } from '../logDriver';
import { isReservedRecipient, type EmailMessage, type EmailSender } from '../message';
import { ReservedDomainGuard } from '../reservedDomainGuard';
import { sendEmailBounded, setEmailSender } from '../index';

function recorder(): EmailSender & { sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    sent,
    async send(m) {
      sent.push(m);
      return { id: 'id1' };
    },
  };
}

describe('isReservedRecipient', () => {
  it.each([
    'a@example.com',
    'a@EXAMPLE.org',
    'a@mail.example.net',
    'a@x.test',
    'a@x.invalid',
    'a@box.localhost',
    'a@foo.example',
    'Owen <a@example.com>',
  ])('%s is reserved', (addr) => expect(isReservedRecipient(addr)).toBe(true));

  it.each(['a@acme.com', 'a@notexample.com', 'a@example.com.au', 'Owen <a@gmail.com>', 'nope'])(
    '%s is not',
    (addr) => expect(isReservedRecipient(addr)).toBe(false),
  );
});

describe('ReservedDomainGuard', () => {
  it('logs a reserved recipient and never calls the real driver (positive control: it logs)', async () => {
    const real = recorder();
    const logged = recorder();
    const guard = new ReservedDomainGuard(real, logged);
    await guard.send({ to: 'qa@example.com', subject: 's', text: 't' });
    expect(logged.sent).toHaveLength(1);
    expect(logged.sent[0]?.to).toEqual(['qa@example.com']);
    expect(real.sent).toHaveLength(0);
  });

  it('sends only the real recipients of a mixed message', async () => {
    const real = recorder();
    const logged = recorder();
    const guard = new ReservedDomainGuard(real, logged);
    const res = await guard.send({ to: ['a@example.com', 'b@acme.com'], subject: 's', text: 't' });
    expect(res).toEqual({ id: 'id1' });
    expect(real.sent[0]?.to).toEqual(['b@acme.com']);
    expect(logged.sent[0]?.to).toEqual(['a@example.com']);
  });

  it('passes a real-only message straight through, and still lets the driver reject an empty one', async () => {
    const real = recorder();
    const guard = new ReservedDomainGuard(real, recorder());
    await guard.send({ to: 'b@acme.com', subject: 's', text: 't' });
    expect(real.sent).toHaveLength(1);
    const strict: EmailSender = {
      send: () => Promise.reject(new Error('Email has no recipients.')),
    };
    await expect(
      new ReservedDomainGuard(strict, recorder()).send({ to: [], subject: 's', text: 't' }),
    ).rejects.toThrow(/recipient/);
  });
});

describe('LogEmailDriver body', () => {
  function spy(): JobLogger & { infos: Array<Record<string, unknown>> } {
    const infos: Array<Record<string, unknown>> = [];
    return { infos, info: (o) => infos.push(o as Record<string, unknown>), error: () => {} };
  }

  it('logs the text body when asked (dev), so a reset link is readable', async () => {
    const logger = spy();
    await new LogEmailDriver(logger, true).send({ to: 'a@x.com', subject: 's', text: 'LINK-1' });
    expect(logger.infos[0]?.text).toBe('LINK-1');
  });

  it('never logs the body by default (production)', async () => {
    const logger = spy();
    await new LogEmailDriver(logger).send({ to: 'a@x.com', subject: 's', text: 'LINK-1' });
    expect(logger.infos).toHaveLength(1);
    expect(JSON.stringify(logger.infos[0])).not.toContain('LINK-1');
  });
});

describe('sendEmailBounded', () => {
  it('returns true when the provider answers in time', async () => {
    setEmailSender(recorder());
    expect(await sendEmailBounded({ to: 'a@x.com', subject: 's', text: 't' })).toBe(true);
    setEmailSender(null);
  });

  it('returns false (never throws) when the provider fails', async () => {
    setEmailSender({ send: () => Promise.reject(new Error('boom')) });
    expect(await sendEmailBounded({ to: 'a@x.com', subject: 's', text: 't' })).toBe(false);
    setEmailSender(null);
  });

  it('gives up on a provider that never answers', async () => {
    vi.useFakeTimers();
    setEmailSender({ send: () => new Promise(() => {}) });
    const p = sendEmailBounded({ to: 'a@x.com', subject: 's', text: 't' }, 5000);
    await vi.advanceTimersByTimeAsync(5001);
    expect(await p).toBe(false);
    vi.useRealTimers();
    setEmailSender(null);
  });
});
