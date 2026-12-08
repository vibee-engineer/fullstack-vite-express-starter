/**
 * envEmail.test.ts — a half-set email config never takes the API down.
 *
 * It used to `process.exit(1)` at boot ("EMAIL_DRIVER=resend requires
 * RESEND_API_KEY and EMAIL_FROM"), so connecting a provider without the From
 * address crash-looped the whole app. Now it warns and falls back to `log`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { emailConfigProblem } from '../env';

describe('emailConfigProblem', () => {
  it('reports resend without a key, or without a From', () => {
    expect(emailConfigProblem({ EMAIL_DRIVER: 'resend', EMAIL_FROM: 'A <a@b.co>' })).toMatch(
      /RESEND_API_KEY and EMAIL_FROM/,
    );
    expect(emailConfigProblem({ EMAIL_DRIVER: 'resend', RESEND_API_KEY: 're_x' })).toMatch(
      /RESEND_API_KEY and EMAIL_FROM/,
    );
  });

  it('reports ses without a region or From', () => {
    expect(emailConfigProblem({ EMAIL_DRIVER: 'ses', EMAIL_FROM: 'a@b.co' })).toMatch(/SES_REGION/);
  });

  it('accepts a complete config and the log driver', () => {
    expect(
      emailConfigProblem({ EMAIL_DRIVER: 'resend', RESEND_API_KEY: 're_x', EMAIL_FROM: 'a@b.co' }),
    ).toBeNull();
    expect(emailConfigProblem({ EMAIL_DRIVER: 'log' })).toBeNull();
  });
});

describe('boot with a half-set email config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  async function boot(vars: Record<string, string>) {
    vi.resetModules();
    for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mod = await import('../env');
    return { mod, exit, warn };
  }

  it('resend without EMAIL_FROM: no exit, warns, falls back to the log driver', async () => {
    const { mod, exit, warn } = await boot({ EMAIL_DRIVER: 'resend', RESEND_API_KEY: 're_dummy' });
    expect(exit).not.toHaveBeenCalled();
    expect(mod.env.EMAIL_DRIVER).toBe('log');
    expect(mod.emailFallbackReason).toMatch(/EMAIL_FROM/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/email misconfigured/));
  });

  it('resend with both settings stays on resend and does not warn', async () => {
    const { mod, exit, warn } = await boot({
      EMAIL_DRIVER: 'resend',
      RESEND_API_KEY: 're_dummy',
      EMAIL_FROM: 'App <noreply@acme.test>',
    });
    expect(exit).not.toHaveBeenCalled();
    expect(mod.env.EMAIL_DRIVER).toBe('resend');
    expect(mod.emailFallbackReason).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});
