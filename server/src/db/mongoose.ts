import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import mongoose from 'mongoose';

import { env } from '../env';
import { logger } from '../logger';

/** Where model modules live: the starter's own, and the app's `src/models/`. */
const MODEL_DIRS = [
  path.resolve(import.meta.dirname, '../../mongoose/models'),
  path.resolve(import.meta.dirname, '../models'),
];

/**
 * Import every model module so every model is registered on the connection.
 * Repositories import their models lazily, so after a restart only the models a
 * request happened to touch exist, and the numbers door (which reads the
 * registered models once and keeps the result) would count a partial set for
 * the life of the process. The list comes from the directories: a new model
 * file needs no edit here.
 */
export async function registerMongoModels(): Promise<void> {
  for (const dir of MODEL_DIRS) {
    if (!fs.existsSync(dir)) continue;
    const files = fs
      .readdirSync(dir)
      .filter((f) => /\.(ts|js)$/.test(f) && !/\.d\.ts$|\.test\./.test(f))
      .sort();
    for (const f of files) await import(pathToFileURL(path.join(dir, f)).href);
  }
}

/**
 * Connect to Mongo and register every model. Called from index.ts before
 * app.listen() when MONGO_URL is set (isMongo === true). Returns the
 * connection: the one handle the numbers door reads.
 */
export async function connectMongo(): Promise<mongoose.Connection> {
  if (!env.MONGO_URL) {
    throw new Error('connectMongo() called without MONGO_URL set.');
  }
  await mongoose.connect(env.MONGO_URL);
  // Never log the URL itself — it carries the DB password.
  const { host, name } = mongoose.connection;
  logger.info({ host, db: name }, 'mongo connected');
  await registerMongoModels();
  return mongoose.connection;
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}
