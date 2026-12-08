/**
 * reservedDomainGuard.ts — a real driver never mails a reserved domain.
 *
 * `example.com`, `.test` and friends cannot receive mail, so a send there only
 * bounces against the app's sending domain and hurts its reputation with the
 * provider. Preview QA registers `@example.com` addresses all the time. Those
 * recipients are logged through the log driver instead; real recipients in the
 * same message are still sent.
 */

import {
  isReservedRecipient,
  recipients,
  type EmailMessage,
  type EmailSender,
  type SentEmail,
} from './message';

export class ReservedDomainGuard implements EmailSender {
  constructor(
    private readonly inner: EmailSender,
    private readonly logOnly: EmailSender,
  ) {}

  async send(message: EmailMessage): Promise<SentEmail> {
    const all = recipients(message.to);
    // Let the inner driver reject a message with no recipients, as it always did.
    if (!all.some(isReservedRecipient)) return this.inner.send(message);
    const real = all.filter((a) => !isReservedRecipient(a));
    const reserved = all.filter((a) => isReservedRecipient(a));
    if (reserved.length > 0) await this.logOnly.send({ ...message, to: reserved });
    if (real.length === 0) return {};
    return this.inner.send({ ...message, to: real });
  }
}
