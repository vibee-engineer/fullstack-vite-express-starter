/** Auth email templates: both html and text, user data escaped. */
import { describe, expect, it } from 'vitest';

import { passwordChangedEmail, passwordResetEmail, verifyEmail } from '../templates';

describe('passwordResetEmail', () => {
  const params = {
    appName: 'Acme <b>&"\'',
    link: 'https://a.test/reset-password#token=abc&x="y"',
    minutes: 60,
  };

  it('returns subject, html and text, with the link in both bodies', () => {
    const mail = passwordResetEmail(params);
    expect(mail.subject).toContain('Acme');
    expect(mail.text).toContain(params.link);
    expect(mail.html).toContain(
      'href="https://a.test/reset-password#token=abc&amp;x=&quot;y&quot;"',
    );
  });

  it('escapes the app name and the link in the html', () => {
    const mail = passwordResetEmail(params);
    expect(mail.html).not.toContain('<b>');
    expect(mail.html).toContain('Acme &lt;b&gt;&amp;&quot;&#39;');
    expect(mail.html).not.toContain('"y"');
  });

  it('says how long the link works', () => {
    expect(passwordResetEmail(params).text).toMatch(/60 minutes/);
  });
});

describe('verifyEmail', () => {
  it('has html and text, the link in both, and escapes the app name', () => {
    const mail = verifyEmail({
      appName: 'A<i>',
      link: 'https://a.test/verify-email#token=t',
      hours: 24,
    });
    expect(mail.text).toContain('https://a.test/verify-email#token=t');
    expect(mail.html).toContain('href="https://a.test/verify-email#token=t"');
    expect(mail.html).not.toContain('<i>');
    expect(mail.text).toMatch(/24 hours/);
  });
});

describe('passwordChangedEmail', () => {
  it('has subject, html and text, escapes the app name, and carries no link', () => {
    const mail = passwordChangedEmail({ appName: 'Acme <b>' });
    expect(mail.subject).toBe('Your password for Acme <b> was changed');
    expect(mail.html).toContain('Acme &lt;b&gt;');
    expect(mail.html).not.toContain('<b>');
    expect(mail.text).toMatch(/was just changed/);
    expect(mail.html + mail.text).not.toMatch(/https?:\/\/|href=/);
  });
});
