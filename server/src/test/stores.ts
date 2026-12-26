/**
 * stores.ts: the memory, Postgres and MongoDB repositories behind one shape.
 * A test sets DATABASE_URL from TEST_DATABASE_URL in `vi.hoisted` (before the
 * app loads) and passes that URL in; Mongo reads TEST_MONGO_URL here.
 */

import type { AuthRepository } from '../repositories/authRepository';
import type { FileRepository } from '../repositories/fileRepository';

const mongoUrl = process.env.TEST_MONGO_URL;
const auth = await import('../repositories/authRepository');
const files = await import('../repositories/fileRepository');

export interface Store {
  name: string;
  skip: boolean;
  /** Empty the store and hand out its two repositories. */
  open: () => Promise<{ auth: AuthRepository; files: FileRepository }>;
  close: () => Promise<void>;
  /** Fast-check runs: fewer against a real database. */
  runs: number;
}

/** The three stores, for tests that must hold on each. `pgUrl` is the caller's: see the header. */
export const stores = (pgUrl: string | undefined): Store[] => [
  {
    name: 'memory',
    skip: false,
    runs: 40,
    open: async () => ({
      auth: auth.createMemoryAuthRepository(),
      files: files.createMemoryFileRepository(),
    }),
    close: async () => {},
  },
  {
    name: 'postgres',
    skip: !pgUrl,
    runs: 12,
    open: async () => {
      const { prisma } = await import('../db/prisma');
      await prisma.file.deleteMany();
      await prisma.session.deleteMany();
      await prisma.authToken.deleteMany();
      await prisma.user.deleteMany();
      return { auth: auth.createPrismaAuthRepository(), files: files.createPrismaFileRepository() };
    },
    close: async () => (await import('../db/prisma')).prisma.$disconnect(),
  },
  {
    name: 'mongo',
    skip: !mongoUrl,
    runs: 12,
    open: async () => {
      const mongoose = (await import('mongoose')).default;
      if (mongoose.connection.readyState !== 1) await mongoose.connect(mongoUrl!);
      await import('../../mongoose/models/File');
      await import('../../mongoose/models/User');
      await import('../../mongoose/models/Session');
      await import('../../mongoose/models/AuthToken');
      for (const c of Object.values(mongoose.connection.collections)) await c.deleteMany({});
      return {
        auth: auth.createMongooseAuthRepository(),
        files: files.createMongooseFileRepository(),
      };
    },
    close: async () => (await import('mongoose')).default.disconnect(),
  },
];
