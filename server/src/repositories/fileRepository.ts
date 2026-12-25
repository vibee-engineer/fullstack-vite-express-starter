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
 * A file belongs to the person who uploaded it: every read and delete takes the
 * caller's `OwnerScope` first and applies the `private` rule of
 * middleware/scope.ts. `totalBytes` alone is unscoped: the disk is shared.
 */

import { isMongo, isPostgres } from '../env';
import { privateOwner, visibleTo, type OwnerScope } from '../middleware/scope';
import { isObjectId } from './taskRepository';

/** A file row including the internal storage key. */
export interface StoredFile {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  storageKey: string;
  /** Who uploaded it; `null` when nobody was signed in. */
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
  /** The read behind a download: `findById`, unless downloads are public (middleware/scope.ts). */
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

  const find = async (scope: OwnerScope, id: string, visibility: 'private' | 'download') => {
    const prisma = await db();
    const row = await prisma.file.findFirst({ where: { id, ...visibleTo(scope, visibility) } });
    return row ? toFile(row) : null;
  };

  return {
    async create(scope, input) {
      const ownerId = privateOwner(scope);
      const prisma = await db();
      const row = await prisma.file.create({ data: { ...input, ownerId } });
      return toFile(row);
    },

    findById: (scope, id) => find(scope, id, 'private'),
    findForDownload: (scope, id) => find(scope, id, 'download'),

    async list(scope, { limit, cursor }) {
      const prisma = await db();
      const where = visibleTo(scope, 'private');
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
      const prisma = await db();
      try {
        // The owner filter is part of the DELETE itself: no read-then-delete window.
        const row = await prisma.file.delete({ where: { id, ...visibleTo(scope, 'private') } });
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

  const find = async (scope: OwnerScope, id: string, visibility: 'private' | 'download') => {
    // The scope first: with sign-in on, no user is a 401 whatever the id looks like.
    const visible = visibleTo(scope, visibility);
    if (!isObjectId(id)) return null;
    const File = await model();
    const doc = await File.findOne({ _id: id, ...visible }).exec();
    return doc ? fromDoc(doc) : null;
  };

  return {
    async create(scope, input) {
      const ownerId = privateOwner(scope);
      const File = await model();
      const doc = await File.create({ ...input, ownerId });
      return fromDoc(doc);
    },

    findById: (scope, id) => find(scope, id, 'private'),
    findForDownload: (scope, id) => find(scope, id, 'download'),

    async list(scope, { limit, cursor }) {
      const File = await model();
      const visible = visibleTo(scope, 'private');
      const pageFilter: Record<string, unknown> = { ...visible };
      if (cursor) {
        const at = isObjectId(cursor)
          ? await File.findOne({ _id: cursor, ...visible }).exec()
          : null;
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
      const visible = visibleTo(scope, 'private');
      if (!isObjectId(id)) return null;
      const File = await model();
      const doc = await File.findOneAndDelete({ _id: id, ...visible }).exec();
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
  let counter = 0;
  const nextId = () => `mem_file_${++counter}_${Date.now().toString(36)}`;

  /** `visibleTo`'s answer as a row test: no `ownerId` in it means every row. */
  const matcher = (scope: OwnerScope, visibility: 'private' | 'download') => {
    const { ownerId } = visibleTo(scope, visibility);
    return (row: StoredFile) => ownerId === undefined || row.ownerId === ownerId;
  };
  const find = async (scope: OwnerScope, id: string, visibility: 'private' | 'download') => {
    const visible = matcher(scope, visibility);
    const row = rows.get(id);
    return row && visible(row) ? row : null;
  };

  return {
    async create(scope, input) {
      const file: StoredFile = {
        id: nextId(),
        createdAt: new Date(),
        ...input,
        ownerId: privateOwner(scope),
      };
      rows.set(file.id, file);
      return file;
    },

    findById: (scope, id) => find(scope, id, 'private'),
    findForDownload: (scope, id) => find(scope, id, 'download'),

    async list(scope, { limit, cursor }) {
      const sorted = [...rows.values()]
        .filter(matcher(scope, 'private'))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
      const start = cursor ? sorted.findIndex((f) => f.id === cursor) + 1 : 0;
      const page = sorted.slice(start, start + limit);
      const nextCursor = start + limit < sorted.length ? (page[page.length - 1]?.id ?? null) : null;
      return { items: page, total: sorted.length, nextCursor };
    },

    async remove(scope, id) {
      const row = await find(scope, id, 'private');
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
