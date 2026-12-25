/**
 * The sign-in setting the tests run under. `setup.ts` serves it in place of
 * shared/src/config/access.ts, so the suite proves every mode whatever this
 * app chose. Change it inside a test to try another setting; put it back after.
 */

import type { AuthMode, FileDownloads } from '@shared/config/access';

export const testAccess: { mode: AuthMode; downloads: FileDownloads } = {
  mode: 'server',
  downloads: 'signed-in',
};
