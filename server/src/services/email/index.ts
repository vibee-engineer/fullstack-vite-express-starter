/**
 * email — pick a driver from env and hand callers one `sendEmail`.
 *
 *   EMAIL_DRIVER=log     → logs, never sends (default; safe in dev)
 *   EMAIL_DRIVER=resend  → Resend HTTP API (RESEND_API_KEY + EMAIL_FROM)
 *   EMAIL_DRIVER=ses     → AWS SES v2 (SES_REGION + EMAIL_FROM; SDK lazy-loaded)
 *
 * ── How the agent should use this ──────────────────────────────────────────
 * Email is almost always fire-and-forget — don't make a user wait on an SMTP
 * round-trip. Send from a background job (but an email the person is waiting
 * on, like a reset link, uses `sendEmailBounded` instead: awaited, 5 s cap):
 *
 *   import { runner } from '../services/jobs';
 *   import { sendEmail } from '../services/email';
 *   import { welcomeEmail } from '../services/email/templates';
 *
 *   const mail = welcomeEmail({ name: user.name, appName: 'Acme' });
 *   runner.enqueue('welcome-email', () => sendEmail({ to: user.email, ...mail }));
 *
 * Templates live in ./templates.ts — copy `welcomeEmail` for each new email.
 */

import { env } from '../../env';
import { logger } from '../../logger';
import { LogEmailDriver } from './logDriver';
import type { EmailMessage, EmailSender, SentEmail } from './message';
import { ReservedDomainGuard } from './reservedDomainGuard';
import { ResendEmailDriver } from './resend';
import { SesEmailDriver } from './ses';

export * from './message';
export * from './templates';
export { LogEmailDriver } from './logDriver';
export { ResendEmailDriver } from './resend';
export { SesEmailDriver } from './ses';
export { ReservedDomainGuard } from './reservedDomainGuard';

let cached: EmailSender | null = null;

function build(): EmailSender {
  // The log driver also prints the text body outside production, so a reset or
  // verification link is readable in the dev log. Never in production.
  const logOnly = new LogEmailDriver(logger, env.NODE_ENV !== 'production');
  // 'onboarding@resend.dev' is Resend's own sandbox sender. A half-set config
  // never gets here (env.ts falls back to the log driver), so this is only the
  // last-resort From for a driver whose EMAIL_FROM was somehow empty.
  const defaultFrom = env.EMAIL_FROM ?? 'onboarding@resend.dev';
  switch (env.EMAIL_DRIVER) {
    case 'resend':
      // Key + From presence is checked in env.ts (a missing one means `log`).
      return new ReservedDomainGuard(
        new ResendEmailDriver({ apiKey: env.RESEND_API_KEY as string, defaultFrom }),
        logOnly,
      );
    case 'ses':
      return new ReservedDomainGuard(
        new SesEmailDriver({ region: env.SES_REGION as string, defaultFrom }),
        logOnly,
      );
    default:
      return logOnly;
  }
}

/** Memoized sender selected by env. */
export function getEmailSender(): EmailSender {
  if (!cached) cached = build();
  return cached;
}

/** Test/dev hook — swap the active sender. Pass `null` to reset. */
export function setEmailSender(sender: EmailSender | null): void {
  cached = sender;
}

/** Send an email through the configured driver. */
export function sendEmail(message: EmailMessage): Promise<SentEmail> {
  return getEmailSender().send(message);
}

/** Longest an auth email may hold a request. A slow provider must not hang it (or a serverless function). */
export const AUTH_EMAIL_TIMEOUT_MS = 5000;

/**
 * Send and WAIT, but never longer than `timeoutMs` and never throwing: for an
 * email a person is waiting on (reset link, verification). `enqueue` alone can
 * be cut off when a serverless function ends, so these are awaited; a failure
 * is logged and the caller carries on (the answer must not reveal it).
 * Resolves `true` when the provider accepted it in time.
 */
export async function sendEmailBounded(
  message: EmailMessage,
  timeoutMs = AUTH_EMAIL_TIMEOUT_MS,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      sendEmail(message),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('email send timed out')), timeoutMs);
      }),
    ]);
    return true;
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'email send failed');
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
