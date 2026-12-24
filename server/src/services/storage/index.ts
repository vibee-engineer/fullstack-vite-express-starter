/**
 * storage — pick a driver from env and hand routes a uniform StorageDriver.
 *
 *   STORAGE_DRIVER=s3     → S3Driver (S3/R2/MinIO; SDK loaded lazily). Your
 *                           own storage always wins.
 *   STORAGE_DRIVER=local  → with FDEV_FILES_TOKEN and FDEV_FILES_URL set (the
 *                           published app), Founding.dev keeps the files
 *                           (@founding-dev/app-files); without them,
 *                           LocalDiskDriver (writes under UPLOAD_DIR).
 *
 * Routes never import a concrete driver — they call `getStorage()`. See
 * routes/files.ts and services/storage/driver.ts.
 */

import { FoundingDriver, hasFoundingFiles } from '@founding-dev/app-files';

import { env } from '../../env';
import { logger } from '../../logger';
import type { StorageDriver } from './driver';
import { LocalDiskDriver } from './localDisk';
import { S3Driver } from './s3';

export * from './driver';
export { LocalDiskDriver } from './localDisk';
export { S3Driver } from './s3';

let cached: StorageDriver | null = null;

/** The storage this app set for itself: its own S3, else this disk. */
function ownStorage(): StorageDriver {
  return env.STORAGE_DRIVER === 's3'
    ? new S3Driver({
        // Presence is guaranteed by the env refine when STORAGE_DRIVER=s3.
        bucket: env.S3_BUCKET as string,
        region: env.S3_REGION as string,
        endpoint: env.S3_ENDPOINT,
      })
    : new LocalDiskDriver(env.UPLOAD_DIR);
}

/** Where uploaded files go. Memoized. */
export function getStorage(): StorageDriver {
  if (!cached) {
    cached =
      env.STORAGE_DRIVER !== 's3' && hasFoundingFiles()
        ? new FoundingDriver({ localDir: env.UPLOAD_DIR, log: (line) => logger.info(line) })
        : ownStorage();
  }
  return cached;
}

/** Where database backups go: never Founding.dev's file storage, which is for uploads. */
export function getBackupStorage(): StorageDriver {
  return ownStorage();
}

/**
 * Once, at boot: files uploaded before this app had a key are copied to
 * Founding.dev in the background. Only files still on this disk can be copied:
 * without a volume for the uploads folder, a publish has already replaced it and
 * earlier files are lost. The originals stay on disk, so an older version of the
 * app still finds them; it does not see files uploaded after the change. A file
 * that could not be copied is still served from disk; the next boot tries again.
 */
export function copyUploadsToFounding(): void {
  const storage = getStorage();
  if (!(storage instanceof FoundingDriver)) return;
  storage.copyLocalUploads().catch((err: unknown) => logger.error({ err }, 'uploads copy failed'));
}

/** Test/dev hook — swap the active driver. Pass `null` to reset. */
export function setStorage(driver: StorageDriver | null): void {
  cached = driver;
}
