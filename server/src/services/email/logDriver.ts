/**
 * logDriver.ts — the default email driver: logs, never sends.
 *
 * This is what a fresh app runs on. It means email code paths (signup →
 * welcome email, etc.) work end-to-end in dev with zero configuration — you see
 * the message in the server log — and NOTHING is accidentally sent to a real
 * inbox before a provider + verified sender are configured. Flip EMAIL_DRIVER
 * to `resend` or `ses` to actually deliver.
 */

import type { JobLogger } from '../jobs/scheduler';
import {
  assertValidMessage,
  recipients,
  type EmailMessage,
  type EmailSender,
  type SentEmail,
} from './message';

export class LogEmailDriver implements EmailSender {
  /**
   * `logBody` also logs the plain-text body. Used outside production only, so a
   * password-reset or verification link is readable in the dev log. A production
   * log never holds a body: a link there is a login for whoever reads the log.
   */
  constructor(
    private readonly logger: JobLogger,
    private readonly logBody = false,
  ) {}

  async send(message: EmailMessage): Promise<SentEmail> {
    assertValidMessage(message);
    this.logger.info(
      {
        to: recipients(message.to),
        from: message.from,
        subject: message.subject,
        hasHtml: Boolean(message.html),
        hasText: Boolean(message.text),
        ...(this.logBody ? { text: message.text } : {}),
      },
      'email (log driver — not sent). Set EMAIL_DRIVER=resend|ses to deliver.',
    );
    return {};
  }
}
