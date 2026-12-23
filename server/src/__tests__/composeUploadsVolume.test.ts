/**
 * composeUploadsVolume.test.ts — uploaded files live on a named volume.
 *
 * The container's own disk is replaced at every publish, so files written to
 * the default UPLOAD_DIR vanish while their database rows stay (the download
 * then answers FILE_CONTENTS_MISSING). The folder the local storage driver
 * writes to must therefore be a mount point of a named volume that survives.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { env } from '../env';

const compose = readFileSync(path.resolve(__dirname, '../../../docker-compose.yml'), 'utf8');

// The server container runs with WORKDIR /app/server (Dockerfile.server).
const defaultUploadDir = path.posix.resolve('/app/server', env.UPLOAD_DIR);

describe('docker-compose.yml uploads volume', () => {
  it('mounts a named volume on the folder the local driver writes to', () => {
    const mount = compose.match(/^\s*-\s*([A-Za-z][\w-]*):(\/app\/server\/[\w/.-]+)\s*$/gm) ?? [];
    expect(mount.map((m) => m.replace(/^\s*-\s*/, '').trim())).toContain(
      `uploads-data:${defaultUploadDir}`,
    );
  });

  it('declares that volume at the top level', () => {
    expect(compose).toMatch(/^volumes:\n(?:\s+[\w-]+:\n)*\s+uploads-data:\n/m);
  });
});
