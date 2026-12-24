/**
 * quota.ts — the cap on all uploaded files together.
 *
 * On local disk, uploads and the database share one disk: an app that fills it
 * with files takes its own database down. Every upload asks here before it
 * writes a byte.
 *
 * Safe against parallel uploads: the check runs one at a time and counts the
 * bytes of uploads that were allowed but have no row yet. One server process is
 * assumed (the published app is one machine).
 */

import { env } from '../../env';
import { getFileRepository } from '../../repositories/fileRepository';
import { serialized } from '../serialized';

let pendingBytes = 0;

const storageFull = () =>
  Object.assign(
    new Error(
      `The app's file storage is full (limit ${Math.round(env.MAX_TOTAL_UPLOAD_BYTES / (1024 * 1024))} MB), so this file was not saved. Delete some files to free space, or ask the app's owner for more room.`,
    ),
    { status: 413, code: 'STORAGE_FULL' },
  );

/** Run `write` (save the bytes, then their row) only if `bytes` more still fit. */
export async function withStorageRoom<T>(bytes: number, write: () => Promise<T>): Promise<T> {
  await serialized('storage-quota', async () => {
    // Read before the query: an upload finishing during it is then counted
    // twice (refuses too early) instead of not at all.
    const pending = pendingBytes;
    const used = await getFileRepository().totalBytes();
    if (used + pending + bytes > env.MAX_TOTAL_UPLOAD_BYTES) throw storageFull();
    pendingBytes += bytes;
  });
  try {
    return await write();
  } finally {
    pendingBytes -= bytes;
  }
}
