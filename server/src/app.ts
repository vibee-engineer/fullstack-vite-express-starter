import { createRequire } from 'node:module';

import express from 'express';
import pinoHttp from 'pino-http';

import { GOOGLE_AUTH_BASE_PATH } from '@shared/googleSignIn';

import { logger } from './logger';
import { corsMiddleware } from './middleware/cors';
import { REQUEST_LOG_REDACT } from './middleware/log-redact';
import { helmetMiddleware } from './middleware/helmet';
import { errorMiddleware } from './middleware/error';
import { apiRouter } from './routes';
import { googleSsoRouter } from './routes/googleSso';

/**
 * createApp — factory. Kept factory-shaped (not top-level exports) so
 * integration tests can `createApp()` per suite without side effects.
 */
export function createApp(opts: { prisma?: unknown; mongoose?: unknown } = {}) {
  const app = express();

  // Trust the private hops in front of us (nginx in compose, Fly's proxy over
  // 6PN, docker networks) and nothing else. Express then takes the first
  // UNTRUSTED address from the right of X-Forwarded-For: the real client,
  // which a client cannot forge by prepending entries. Never `true`: that
  // trusts any client-sent header (rate limits and audit IPs become spoofable).
  app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal']);

  // Founding.dev numbers door: keep it. It mounts nothing until the live app has its key.
  // First on purpose: before pinoHttp (the bearer must never reach a log) and before sign-in.
  // Loads the package only when a database handle is passed: prisma (Postgres) or mongoose (Mongo).
  if (opts.prisma || opts.mongoose) {
    const { mountFoundingDev } = createRequire(import.meta.url)('@founding-dev/app-mcp');
    // The package has no `error` on this logger, so its one "not mounted" note goes to pino, not stderr.
    mountFoundingDev(app, {
      ...(opts.prisma
        ? { prisma: opts.prisma, metadata: 'postgres' }
        : { mongoose: opts.mongoose }),
      logger: { log: (m: string) => logger.info(m) },
    });
  }

  app.use(
    pinoHttp({
      logger,
      // set-cookie carries the live session token on register, login and reset-password.
      redact: REQUEST_LOG_REDACT,
    }),
  );
  app.use(helmetMiddleware);
  app.use(corsMiddleware);
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', apiRouter);
  // Browser-facing Google sign-in steps (the broker's return path is /auth/google/callback).
  app.use(GOOGLE_AUTH_BASE_PATH, googleSsoRouter);

  // 404 for unmatched /api routes.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { message: 'Not found', code: 'NOT_FOUND' } });
  });

  app.use(errorMiddleware);

  return app;
}
