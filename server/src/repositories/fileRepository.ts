/**
 * fileRepository.ts — metadata for uploaded files, mirroring taskRepository.
 *
 * The BYTES live in the storage driver (services/storage); this repository
 * stores only the row that points at them: filename, content type, size, and
 * the opaque `storageKey`. Routes read/write through this interface, so the
 * same upload flow runs on Postgres, Mongo, or the in-memory store.
 *
 * `storageKey` is internal — the route maps a `StoredFile` to the `FileMeta`
 * wire type (dropping the key, adding the download url) before responding.
 *
 * A file belongs to whoever uploaded it: every read and delete takes the
 * caller's `OwnerScope` first and applies the file rules of
 * middleware/scope.ts. `totalBytes` alone is unscoped: the disk is shared.
 * Ids are random UUIDs, because in an app with no sign-in the id is what opens
 * a file.
 */

import { randomUUID } from 'node:crypto';

import { isMongo, isPostgres } from '../env';
import { mayDownload, newOwner, privateOwners, type OwnerScope } from '../middleware/scope';

/** A file row including the internal storage key. */
export interface StoredFile {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  storageKey: string;
  /** A user id, `visitor:<hash>` for a browser, or `null` for the app's own files. */
  ownerId: string | null;
  createdAt: Date;
}

export interface NewFile {
  filename: string;
  contentType: string;
  size: number;
  storageKey: string;
}

export interface FileRepository {
  /** Created as the scope's owner. */
  create(scope: OwnerScope, input: NewFile): Promise<StoredFile>;
  findById(scope: OwnerScope, id: string): Promise<StoredFile | null>;
  /** The read behind a download: any row `mayDownload` allows (middleware/scope.ts). */
  findForDownload(scope: OwnerScope, id: string): Promise<StoredFile | null>;
  /** Newest first. `total` ignores `limit`. */
  list(
    scope: OwnerScope,
    query: { limit: number; cursor?: string },
  ): Promise<{ items: StoredFile[]; total: number; nextCursor: string | null }>;
  /** Deletes the row and returns it (so the caller can delete the blob), or null. */
  remove(scope: OwnerScope, id: string): Promise<StoredFile | null>;
  /** Bytes held by every file of every owner (the storage cap reads this). */
  totalBytes(): Promise<number>;
}

// ---------------------------------------------------------------------------
// Prisma / Postgres
// ---------------------------------------------------------------------------

export function createPrismaFileRepository(): FileRepository {
  const db = async () => (await import('../db/prisma')).prisma;

  const toFile = (row: {
    id: string;
    filename: string;
    contentType: string;
    size: number;
    storageKey: string;
    ownerId: string | null;
    createdAt: Date;
  }): StoredFile => ({ ...row });

  /** The `where` part that keeps a query to the scope's own files. */
  const own = (scope: OwnerScope) => {
    const owners = privateOwners(scope);
    return owners ? { ownerId: { in: owners } } : {};
  };

  return {
    async create(scope, input) {
      const ownerId = newOwner(scope);
      const prisma = await db();
      const row = await prisma.file.create({ data: { ...input, id: randomUUID(), ownerId } });
      return toFile(row);
    },

    async findById(scope, id) {
      const where = { id, ...own(scope) };
      const prisma = await db();
      const row = await prisma.file.findFirst({ where });
      return row ? toFile(row) : null;
    },

    async findForDownload(scope, id) {
      const prisma = await db();
      const row = await prisma.file.findUnique({ where: { id } });
      return mayDownload(scope, row) ? toFile(row) : null;
    },

    async list(scope, { limit, cursor }) {
      const where = own(scope);
      const prisma = await db();
      const [rows, total] = await Promise.all([
        prisma.file.findMany({
          where,
          // id tiebreak: a stable total order, so a cursor never skips/repeats.
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        }),
        prisma.file.count({ where }),
      ]);
      const page = rows.slice(0, limit);
      const nextCursor = rows.length > limit ? (page[page.length - 1]?.id ?? null) : null;
      return { items: page.map(toFile), total, nextCursor };
    },

    async remove(scope, id) {
      const where = { id, ...own(scope) };
      const prisma = await db();
      try {
        // The owner filter is part of the DELETE itself: no read-then-delete window.
        const row = await prisma.file.delete({ where });
        return toFile(row);
      } catch (err) {
        if (
          typeof err === 'object' &&
          err !== null &&
          (err as { code?: string }).code === 'P2025'
        ) {
          return null;
        }
        throw err;
      }
    },

    async totalBytes() {
      const prisma = await db();
      const sum = await prisma.file.aggregate({ _sum: { size: true } });
      return sum._sum.size ?? 0;
    },
  };
}

// ---------------------------------------------------------------------------
// Mongoose / Mongo
// ---------------------------------------------------------------------------

export function createMongooseFileRepository(): FileRepository {
  const model = async () => (await import('../../mongoose/models/File')).File;

  const fromDoc = (doc: {
    _id: unknown;
    filename: string;
    contentType: string;
    size: number;
    storageKey: string;
    ownerId?: string | null;
    createdAt: Date;
  }): StoredFile => ({
    id: String(doc._id),
    filename: doc.filename,
    contentType: doc.contentType,
    size: doc.size,
    storageKey: doc.storageKey,
    ownerId: doc.ownerId ?? null,
    createdAt: doc.createdAt,
  });

  /** The filter part that keeps a query to the scope's own files. */
  const own = (scope: OwnerScope) => {
    const owners = privateOwners(scope);
    return owners ? { ownerId: { $in: owners } } : {};
  };

  return {
    async create(scope, input) {
      const ownerId = newOwner(scope);
      const File = await model();
      const doc = await File.create({ ...input, _id: randomUUID(), ownerId });
      return fromDoc(doc);
    },

    async findById(scope, id) {
      const filter = { _id: id, ...own(scope) };
      const File = await model();
      const doc = await File.findOne(filter).exec();
      return doc ? fromDoc(doc) : null;
    },

    async findForDownload(scope, id) {
      const File = await model();
      const doc = await File.findById(id).exec();
      const file = doc ? fromDoc(doc) : null;
      return mayDownload(scope, file) ? file : null;
    },

    async list(scope, { limit, cursor }) {
      const visible = own(scope);
      const File = await model();
      const pageFilter: Record<string, unknown> = { ...visible };
      if (cursor) {
        const at = await File.findOne({ _id: cursor, ...visible }).exec();
        if (at) {
          pageFilter.$or = [
            { createdAt: { $lt: at.createdAt } },
            { createdAt: at.createdAt, _id: { $lt: at._id } },
          ];
        }
      }
      const [docs, total] = await Promise.all([
        File.find(pageFilter)
          .sort({ createdAt: -1, _id: -1 })
          .limit(limit + 1)
          .exec(),
        File.countDocuments(visible).exec(),
      ]);
      const page = docs.slice(0, limit);
      const nextCursor = docs.length > limit ? String(page[page.length - 1]?._id) : null;
      return { items: page.map(fromDoc), total, nextCursor };
    },

    async remove(scope, id) {
      const filter = { _id: id, ...own(scope) };
      const File = await model();
      const doc = await File.findOneAndDelete(filter).exec();
      return doc ? fromDoc(doc) : null;
    },

    async totalBytes() {
      const File = await model();
      const [sum] = await File.aggregate<{ bytes: number }>([
        { $group: { _id: null, bytes: { $sum: '$size' } } },
      ]).exec();
      return sum?.bytes ?? 0;
    },
  };
}

// ---------------------------------------------------------------------------
// In-memory (SKIP_DB=1 dev mode + unit tests)
// ---------------------------------------------------------------------------

export function createMemoryFileRepository(): FileRepository {
  const rows = new Map<string, StoredFile>();

  /** Whether a row is one of the scope's own files. */
  const own = (scope: OwnerScope) => {
    const owners = privateOwners(scope);
    return (row: StoredFile) =>
      owners === null || (row.ownerId !== null && owners.includes(row.ownerId));
  };
  const findOwn = (scope: OwnerScope, id: string) => {
    const mine = own(scope);
    const row = rows.get(id);
    return row && mine(row) ? row : null;
  };

  return {
    async create(scope, input) {
      const file: StoredFile = {
        ...input,
        id: randomUUID(),
        createdAt: new Date(),
        ownerId: newOwner(scope),
      };
      rows.set(file.id, file);
      return file;
    },

    async findById(scope, id) {
      return findOwn(scope, id);
    },

    async findForDownload(scope, id) {
      const row = rows.get(id) ?? null;
      return mayDownload(scope, row) ? row : null;
    },

    async list(scope, { limit, cursor }) {
      // The Map keeps insertion order, so reversed + a stable sort is newest first.
      const sorted = [...rows.values()]
        .reverse()
        .filter(own(scope))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const start = cursor ? sorted.findIndex((f) => f.id === cursor) + 1 : 0;
      const page = sorted.slice(start, start + limit);
      const nextCursor = start + limit < sorted.length ? (page[page.length - 1]?.id ?? null) : null;
      return { items: page, total: sorted.length, nextCursor };
    },

    async remove(scope, id) {
      const row = findOwn(scope, id);
      if (!row) return null;
      rows.delete(id);
      return row;
    },

    async totalBytes() {
      return [...rows.values()].reduce((sum, f) => sum + f.size, 0);
    },
  };
}

// ---------------------------------------------------------------------------
// Selector
// ---------------------------------------------------------------------------

let cached: FileRepository | null = null;

export function getFileRepository(): FileRepository {
  if (!cached) {
    cached = isPostgres
      ? createPrismaFileRepository()
      : isMongo
        ? createMongooseFileRepository()
        : createMemoryFileRepository();
  }
  return cached;
}

/** Test/dev hook — swap the active repository. Pass `null` to reset. */
export function setFileRepository(repo: FileRepository | null): void {
  cached = repo;
}
