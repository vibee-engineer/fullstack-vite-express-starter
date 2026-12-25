/**
 * env.ts — zod-validated environment. Import `env` anywhere; if `process.env`
 * is malformed at boot, the app fails fast with a readable error instead
 * of a mystery undefined-crash 30 seconds later.
 */
import { z } from 'zod';

/** `SKIP_DB` is a string in the environment; treat only these as "on". */
const truthy = new Set(['1', 'true', 'yes', 'on']);

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3001),
    DATABASE_URL: z.string().optional(),
    MONGO_URL: z.string().optional(),
    ALLOWED_ORIGIN: z.string().url().default('http://localhost:8888'),
    /**
     * The app's public origin, e.g. https://app.example.com. Links in emails
     * (password reset, email verification) are built from it, NEVER from the
     * request's Host header. Unset falls back to ALLOWED_ORIGIN. See
     * services/auth/appUrl.ts. Plain string on purpose: a typo must not crash boot.
     */
    APP_URL: z.string().optional(),
    /** The name emails use for the app ("... your account on <APP_NAME>"). Default "the app". */
    APP_NAME: z.string().trim().min(1).max(80).default('the app'),
    /**
     * Dev-only escape hatch. `SKIP_DB=1 npm run dev` boots the API with an
     * in-memory repository so you can work on the client before Postgres or
     * Mongo is up. IGNORED when NODE_ENV=production — see `skipDb` below.
     */
    SKIP_DB: z.string().optional(),

    // ── Auth brute-force protection (see middleware/rate-limit.ts) ──────────
    /** Failed login/register attempts allowed per client per 15 minutes. */
    AUTH_RATE_LIMIT: z.coerce.number().int().positive().default(10),
    /** Requests per client per 15 minutes to the endpoints that SEND an email (forgot-password, resend-verification). Counts every request. */
    EMAIL_RATE_LIMIT: z.coerce.number().int().positive().default(10),
    /**
     * Opt-in: make people confirm their email before they can sign in. Off by
     * default: the verify email is not sent and login is never gated. Turn it on
     * only after email sends for real (see services/auth/emailVerification.ts).
     */
    AUTH_REQUIRE_VERIFIED_EMAIL: z.string().optional(),

    // ── Continue with Google (see services/auth/googleSso.ts, googleLink.ts) ─
    // Set by Founding Dev when the builder turns Google sign-in on. All three
    // FDEV_AUTH_* unset = the Google button and routes stay off. Plain strings:
    // a malformed value must not crash boot; googleSso.ts reports it instead.
    /** The broker's origin (no path), e.g. https://api.foundingdev.com. */
    FDEV_AUTH_URL: z.string().optional(),
    /** This app's id at the broker. */
    FDEV_AUTH_APP_ID: z.string().optional(),
    /** This app's secret at the broker. Server-only; never sent to a browser. */
    FDEV_AUTH_APP_SECRET: z.string().optional(),
    /** The builder's Founding Dev account email: that person is this app's owner. */
    FDEV_OWNER_EMAIL: z.string().optional(),
    /** The builder's Google email when it differs from FDEV_OWNER_EMAIL: also owner. */
    FDEV_OWNER_GOOGLE_EMAIL: z.string().optional(),
    /**
     * PREVIEW ONLY. A random secret (32 bytes) the platform puts in the preview env and
     * never in a published app's. It switches on POST /auth/google/preview-test, which
     * only a caller holding it (header X-Fdev-Preview-Test) can use. See previewTestToken().
     */
    FDEV_PREVIEW_TEST_TOKEN: z.string().optional(),
    // ── File uploads (see server/src/services/storage) ──────────────────────
    /** Where the local-disk storage driver writes. Default `./uploads`. */
    UPLOAD_DIR: z.string().default('uploads'),
    /** `local` (default, disk) or `s3` (S3/R2/any S3-compatible bucket). */
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    /** Max accepted upload size in bytes. Default 10 MB. */
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(10 * 1024 * 1024),
    /**
     * Cap on all uploaded files together, in bytes. Default 500 MB: on local
     * disk, uploads and the database share one disk. See services/storage/quota.ts.
     */
    MAX_TOTAL_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(500 * 1024 * 1024),
    /** S3 driver config — required only when STORAGE_DRIVER=s3. */
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().optional(),
    /** Custom endpoint for R2 / MinIO / Spaces. Omit for AWS S3. */
    S3_ENDPOINT: z.string().url().optional(),
    /** Public base URL for objects, if the bucket is served publicly. */
    S3_PUBLIC_URL: z.string().url().optional(),

    // ── Email (see server/src/services/email) ───────────────────────────────
    /** `log` (default, no-op that logs), `resend` (HTTP API), or `ses` (AWS). */
    EMAIL_DRIVER: z.enum(['log', 'resend', 'ses']).default('log'),
    /** Default From address, e.g. "App <hello@yourdomain.com>". */
    EMAIL_FROM: z.string().optional(),
    /** Required when EMAIL_DRIVER=resend. */
    RESEND_API_KEY: z.string().optional(),
    /** Required when EMAIL_DRIVER=ses. Needs @aws-sdk/client-sesv2 installed. */
    SES_REGION: z.string().optional(),

    // ── Backups (see server/src/services/backups) ───────────────────────────
    /** Storage-key prefix backups live under. Default `backups`. */
    BACKUP_PREFIX: z.string().default('backups'),
    /** How many recent backups to keep; older ones are pruned. Default 7. */
    BACKUP_RETENTION: z.coerce.number().int().positive().default(7),
    /** Local time "HH:MM" for the daily backup job. Unset = no scheduled backup. */
    BACKUP_DAILY_AT: z.string().optional(),
  })
  .refine((v) => skipDbRequested(v) || Boolean(v.DATABASE_URL || v.MONGO_URL), {
    message:
      'Either DATABASE_URL (Postgres) or MONGO_URL (Mongo) must be set. ' +
      'For local dev without a database, run `docker compose up -d db` or set SKIP_DB=1.',
    path: ['DATABASE_URL'],
  })
  .refine((v) => v.STORAGE_DRIVER !== 's3' || Boolean(v.S3_BUCKET && v.S3_REGION), {
    message: 'STORAGE_DRIVER=s3 requires S3_BUCKET and S3_REGION.',
    path: ['S3_BUCKET'],
  });

function skipDbRequested(v: { NODE_ENV?: string; SKIP_DB?: string }): boolean {
  return truthy.has(String(v.SKIP_DB ?? '').toLowerCase()) && v.NODE_ENV !== 'production';
}

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

/**
 * A half-set email config must never take the API down (it used to exit(1) at
 * boot, so connecting a provider without the From address crash-looped the
 * whole app). Report what is missing and fall back to the log driver, which
 * sends nothing. Returns `null` when the config is usable.
 */
export function emailConfigProblem(v: {
  EMAIL_DRIVER: 'log' | 'resend' | 'ses';
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  SES_REGION?: string;
}): string | null {
  if (v.EMAIL_DRIVER === 'resend' && !(v.RESEND_API_KEY && v.EMAIL_FROM)) {
    return 'EMAIL_DRIVER=resend needs RESEND_API_KEY and EMAIL_FROM';
  }
  if (v.EMAIL_DRIVER === 'ses' && !(v.SES_REGION && v.EMAIL_FROM)) {
    return 'EMAIL_DRIVER=ses needs SES_REGION and EMAIL_FROM';
  }
  return null;
}

/** Why email fell back to the log driver at boot, or `null`. Shown at boot and by the email service. */
export const emailFallbackReason = emailConfigProblem(parsed.data);
if (emailFallbackReason) {
  console.warn(`email misconfigured: ${emailFallbackReason}; logging instead of sending.`);
}

export const env = emailFallbackReason
  ? { ...parsed.data, EMAIL_DRIVER: 'log' as const }
  : parsed.data;

/**
 * True when the DB connection is being deliberately skipped.
 *
 * Production NEVER honors SKIP_DB: a prod deploy that silently ran on an
 * in-memory store would lose every write, so the flag is hard-gated on
 * `NODE_ENV !== 'production'` and a prod boot without a connection string
 * still fails the refine above.
 */
export const skipDb = skipDbRequested(env);

/** True when Postgres (Prisma) is the active DB. */
export const isPostgres = !skipDb && Boolean(env.DATABASE_URL);
/** True when Mongo (Mongoose) is the active DB. */
export const isMongo = !skipDb && !isPostgres && Boolean(env.MONGO_URL);

/** True when sign-in requires a confirmed email (AUTH_REQUIRE_VERIFIED_EMAIL). Read at call time. */
export function requireVerifiedEmail(): boolean {
  return truthy.has(String(env.AUTH_REQUIRE_VERIFIED_EMAIL ?? '').toLowerCase());
}

/**
 * True when Founding Dev has turned "Continue with Google" on for this app:
 * all three FDEV_AUTH_* values are set. Any one missing = the Google button,
 * routes and owner-from-env rule stay off. Read at call time.
 */
export function googleSignInEnabled(): boolean {
  return Boolean(
    env.FDEV_AUTH_URL?.trim() && env.FDEV_AUTH_APP_ID?.trim() && env.FDEV_AUTH_APP_SECRET?.trim(),
  );
}

/** The header a caller of the preview test sign-in sends, with the token as its value. */
export const PREVIEW_TEST_HEADER = 'x-fdev-preview-test';

/** 32 random bytes are at least 43 characters in any common encoding; anything shorter is not a token. */
const PREVIEW_TEST_TOKEN_MIN_LENGTH = 32;

/**
 * The preview test sign-in's secret, or `null` when it is off: unset, blank or too
 * short to be a real token. The route exists only while this is non-null (and Google
 * sign-in is on), so a published app, which never gets the variable, has no such route.
 * Read at call time.
 */
export function previewTestToken(): string | null {
  const token = env.FDEV_PREVIEW_TEST_TOKEN?.trim() ?? '';
  return token.length >= PREVIEW_TEST_TOKEN_MIN_LENGTH ? token : null;
}
