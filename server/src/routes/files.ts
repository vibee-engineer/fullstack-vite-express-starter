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

import { Router } from 'express';
import { IdParamSchema, PaginationQuerySchema } from '@shared/schemas/common';
import type { FileMeta } from '@shared/types';

import { logger } from '../logger';
import { asyncHandler } from '../middleware/async-handler';
import { downloadAccess, filesAccess } from '../middleware/auth';
import { ownerScope } from '../middleware/scope';
import { uploadSingle } from '../middleware/upload';
import { validate } from '../middleware/validate';
import { getFileRepository, type StoredFile } from '../repositories/fileRepository';
import { getStorage } from '../services/storage';
import { withStorageRoom } from '../services/storage/quota';

export const filesRouter = Router();

// Every file route names its guard: `filesAccess`, or `downloadAccess` for the
// download. Both follow the app's sign-in setting (shared/src/config/access.ts),
// so never remove them: change the setting. They sit here (not on the mount in
// routes/index.ts) so they hold wherever this router is mounted.
// Who sees which file is decided by ownerScope(req) in the repository: your own
// files only; another owner's id answers 404. No sign-in: the files of your own
// browser, and anyone with a file's address can open it (middleware/scope.ts).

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

/** A failed delete leaves unused bytes, never a dangling row: log which ones. */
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
  filesAccess,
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
      await getStorage().save(storageKey, file.buffer, contentType);
      try {
        return await getFileRepository().create(scope, {
          filename,
          contentType,
          size: file.size,
          storageKey,
        });
      } catch (err) {
        // The row failed after the blob was written — don't leak an orphan blob.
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
  filesAccess,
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
  filesAccess,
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
  downloadAccess,
  validate(IdParamSchema, 'params'),
  asyncHandler(async (req, res, next) => {
    const { id } = req.params as { id: string };
    const file = await getFileRepository().findForDownload(ownerScope(req), id);
    if (!file) return next(notFound(id));

    let stream;
    try {
      stream = await getStorage().getStream(file.storageKey);
    } catch {
      // Row exists but the blob is gone (manual bucket edit, failed cleanup).
      return next({
        status: 404,
        message: 'File contents are no longer available.',
        code: 'FILE_CONTENTS_MISSING',
      });
    }

    res.setHeader('Content-Type', file.contentType);
    // Who may open this depends on the request: no shared cache may keep it.
    res.setHeader('Cache-Control', 'private');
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
    stream.on('error', () => {
      if (!res.headersSent) res.status(500);
      res.end();
    });
    stream.pipe(res);
  }),
);

/** DELETE /api/files/:id → 204 | 404. Removes the row AND the blob. */
filesRouter.delete(
  '/:id',
  filesAccess,
  validate(IdParamSchema, 'params'),
  asyncHandler(async (req, res, next) => {
    const { id } = req.params as { id: string };
    const removed = await getFileRepository().remove(ownerScope(req), id);
    if (!removed) return next(notFound(id));
    await deleteBlob(removed.storageKey);
    res.status(204).end();
  }),
);
