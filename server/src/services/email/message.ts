/**
 * message.ts — the email seam's shared types + validation.
 *
 * Every driver (log / resend / ses) takes the same `EmailMessage` and returns
 * the same `SentEmail`, so switching providers is a one-line env change.
 */

export interface EmailMessage {
  to: string | string[];
  subject: string;
  /** HTML body. At least one of html/text must be present. */
  html?: string;
  /** Plain-text body (recommended alongside html for deliverability). */
  text?: string;
  /** Overrides the default From (env EMAIL_FROM). */
  from?: string;
  replyTo?: string;
}

export interface SentEmail {
  /** Provider message id when available (resend/ses); undefined for the log driver. */
  id?: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<SentEmail>;
}

/** Normalize recipients to a non-empty array. */
export function recipients(to: string | string[]): string[] {
  return (Array.isArray(to) ? to : [to]).map((s) => s.trim()).filter(Boolean);
}

/**
 * Validate a message before a driver touches the network. Throws on a bad
 * message so a provider never rejects a half-formed request (and a log-driver
 * dev never ships an email with no body).
 */
export function assertValidMessage(message: EmailMessage): void {
  if (recipients(message.to).length === 0) {
    throw new Error('Email has no recipients.');
  }
  if (!message.subject || !message.subject.trim()) {
    throw new Error('Email has no subject.');
  }
  if (!message.html && !message.text) {
    throw new Error('Email has no body (set html and/or text).');
  }
}

/**
 * Reserved domains (RFC 2606 / 6761): `example.com|net|org` and every name under
 * `.test`, `.invalid`, `.localhost`, `.example`. Nothing there can receive mail,
 * so a send only produces a bounce against the app's sending domain. QA and
 * seed data use these addresses all the time.
 */
const RESERVED_NAMES = ['example.com', 'example.net', 'example.org'];
const RESERVED_TLDS = ['test', 'invalid', 'localhost', 'example'];

/** True when the address ends in a reserved domain. Accepts `Name <a@b.c>` too. */
export function isReservedRecipient(address: string): boolean {
  const m = /<([^>]+)>/.exec(address);
  const bare = (m?.[1] ?? address).trim().toLowerCase();
  const at = bare.lastIndexOf('@');
  if (at === -1) return false;
  const host = bare.slice(at + 1).replace(/\.$/, '');
  if (RESERVED_NAMES.some((n) => host === n || host.endsWith(`.${n}`))) return true;
  const tld = host.slice(host.lastIndexOf('.') + 1);
  return RESERVED_TLDS.includes(tld);
}
