/**
 * files.ts — upload / list / download / delete, over the storage driver.
 *
 * Two layers, cleanly split:
 *   - BYTES go through `getStorage()` (services/storage) — local disk or S3.
 *   - METADATA goes through `getFileRepository()` — the DB row that points at
 *     the bytes.
 * A route never touches the filesystem or the DB client directly.
 *
 * The storage key is generated server-side (random, decoupled from the DB id)
 * so a client can neither choose where its bytes land nor guess another file's
 * key. Clients only ever see the opaque id + a `/api/files/:id` url.
 */

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream';

import { Router } from 'express';
import { IdParamSchema, PaginationQuerySchema } from '@shared/schemas/common';
import type { FileMeta } from '@shared/types';

import { logger } from '../logger';
import { asyncHandler } from '../middleware/async-handler';
import { authRequired } from '../middleware/auth';
import { ownerScope } from '../middleware/scope';
import { uploadSingle } from '../middleware/upload';
import { validate } from '../middleware/validate';
import { getFileRepository, type StoredFile } from '../repositories/fileRepository';
import { getStorage } from '../services/storage';
import { withStorageRoom } from '../services/storage/quota';

export const filesRouter = Router();

// Every file route needs a signed-in user. Without this the app's own address
// was enough to list, download, upload and delete every file. The guard sits on
// the router (not the mount in routes/index.ts) so it holds wherever this
// router is mounted. 401 UNAUTHENTICATED comes from `authRequired`.
// Who sees which file is decided by ownerScope(req) in the repository: your own
// files only; another user's id answers 404.
filesRouter.use(authRequired);

const notFound = (id: string) => ({
  status: 404,
  message: `No file with id "${id}".`,
  code: 'FILE_NOT_FOUND',
});

/** Row → wire shape: drop storageKey, add the download url. */
function toMeta(file: StoredFile): FileMeta {
  return {
    id: file.id,
    filename: file.filename,
    contentType: file.contentType,
    size: file.size,
    url: `/api/files/${file.id}`,
    createdAt: file.createdAt.toISOString(),
  };
}

/** Clean up after a save that failed. If that fails too, log which bytes are left. */
async function deleteBlob(storageKey: string): Promise<void> {
  await getStorage()
    .delete(storageKey)
    .catch((err: unknown) =>
      logger.error({ err, storageKey }, 'file delete failed; its bytes are still in storage'),
    );
}

/** Keep only a safe basename; strip any client-supplied path. Fallback: "file". */
function sanitizeFilename(original: string): string {
  const base = path
    .basename(original || '')
    .replace(/[\u0000-\u001f]/g, '')
    .trim();
  return base.length > 0 ? base.slice(0, 255) : 'file';
}

/** POST /api/files (multipart form-data, field `file`) → 201 FileMeta */
filesRouter.post(
  '/',
  uploadSingle('file'),
  asyncHandler(async (req, res, next) => {
    const file = req.file;
    if (!file) {
      return next({
        status: 400,
        message: 'No file uploaded — send multipart/form-data with a "file" field.',
        code: 'NO_FILE',
      });
    }

    const filename = sanitizeFilename(file.originalname);
    const ext = path.extname(filename).slice(0, 20); // bounded, keeps the dot
    const storageKey = `${randomUUID()}${ext}`;
    const contentType = file.mimetype || 'application/octet-stream';

    const scope = ownerScope(req);
    const stored = await withStorageRoom(file.size, async () => {
      try {
        await getStorage().save(storageKey, file.buffer, contentType, { filename });
        return await getFileRepository().create(scope, {
          filename,
          contentType,
          size: file.size,
          storageKey,
        });
      } catch (err) {
        // No row, so nobody can reach the bytes: don't leave them behind. A save that
        // failed may still have stored them (only its reply got lost).
        await deleteBlob(storageKey);
        throw err;
      }
    });

    res.status(201).json(toMeta(stored));
  }),
);

/** GET /api/files?limit=50&cursor= → { items, total, nextCursor } */
filesRouter.get(
  '/',
  validate(PaginationQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { limit, cursor } = req.query as unknown as { limit: number; cursor?: string };
    const { items, total, nextCursor } = await getFileRepository().list(ownerScope(req), {
      limit,
      cursor,
    });
    res.json({ items: items.map(toMeta), total, nextCursor });
  }),
);

/** GET /api/files/:id/meta → FileMeta | 404 */
filesRouter.get(
  '/:id/meta',
  validate(IdParamSchema, 'params'),
  asyncHandler(async (req, res, next) => {
    const { id } = req.params as { id: string };
    const file = await getFileRepository().findById(ownerScope(req), id);
    if (!file) return next(notFound(id));
    res.json(toMeta(file));
  }),
);

/** GET /api/files/:id → the raw bytes (streamed) | 404 */
filesRouter.get(
  '/:id',
  validate(IdParamSchema, 'params'),
  asyncHandler(async (req, res, next) => {
    const { id } = req.params as { id: string };
    const file = await getFileRepository().findById(ownerScope(req), id);
    if (!file) return next(notFound(id));

    let stream;
    try {
      stream = await getStorage().getStream(file.storageKey);
    } catch (err) {
      // A store that answers "cannot right now" (it says so with a status) is
      // not a missing file: pass its own message on.
      const { status } = err as { status?: number };
      if (typeof status === 'number' && status !== 404) return next(err);
      // Row exists but the blob is gone (manual bucket edit, failed cleanup).
      return next({
        status: 404,
        message: 'File contents are no longer available.',
        code: 'FILE_CONTENTS_MISSING',
      });
    }

    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Length', String(file.size));
    // `inline` so browsers preview images/pdfs. filename= must be Latin-1
    // (setHeader throws ERR_INVALID_CHAR otherwise); the real name rides in
    // RFC 5987 filename*. contentType is CLIENT-chosen, so anything a browser
    // would execute (html/svg/xml/js) is forced to download and sandboxed —
    // otherwise an upload is stored XSS on the app's own origin.
    const ascii = file.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    const active = /html|xml|svg|javascript|ecmascript/i.test(file.contentType);
    res.setHeader(
      'Content-Disposition',
      `${active ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    );
    if (active) res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    // `pipeline`, not `pipe`: a visitor who leaves mid-download also closes the
    // stream from the store, and a broken one never ends as a complete answer.
    pipeline(stream, res, (err) => {
      if (err) logger.warn({ err }, 'download cut short');
    });
  }),
);

/** DELETE /api/files/:id → 204 | 404. Removes the blob AND the row. */
filesRouter.delete(
  '/:id',
  validate(IdParamSchema, 'params'),
  asyncHandler(async (req, res, next) => {
    const { id } = req.params as { id: string };
    const file = await getFileRepository().findById(ownerScope(req), id);
    if (!file) return next(notFound(id));
    // Bytes first, then the row. If the store cannot remove them the error goes to
    // the person and the file stays listed, so they can try again; 204 always means
    // gone. Removing the bytes again is safe.
    await getStorage().delete(file.storageKey);
    await getFileRepository().remove(ownerScope(req), id);
    res.status(204).end();
  }),
);
