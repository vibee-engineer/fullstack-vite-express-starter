/**
 * localDisk.test.ts — the default storage driver against a real temp dir.
 */

import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalDiskDriver } from '../localDisk';
import { driverContract } from './driverContract';

let dir: string;
let driver: LocalDiskDriver;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'storage-'));
  driver = new LocalDiskDriver(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

driverContract('LocalDiskDriver', () => driver);

describe('LocalDiskDriver', () => {
  it('refuses path-traversal keys (cannot escape baseDir)', async () => {
    await expect(
      driver.save('../escape.txt', Buffer.from('x'), 'text/plain'),
    ).resolves.toBeUndefined();
    // The traversal was stripped, so the file landed INSIDE dir, not above it.
    const parent = path.dirname(dir);
    await expect(stat(path.join(parent, 'escape.txt'))).rejects.toBeTruthy();
    // A blatant absolute-escape attempt also stays contained.
    await expect(
      driver.save('../../../../../../tmp/pwned-storage-test', Buffer.from('x'), 'text/plain'),
    ).resolves.toBeUndefined();
    await expect(stat('/tmp/pwned-storage-test')).rejects.toBeTruthy();
  });
});
