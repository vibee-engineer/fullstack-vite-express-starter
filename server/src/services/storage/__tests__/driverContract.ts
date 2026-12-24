/**
 * driverContract — what every StorageDriver must do. Run by each driver's test.
 */

import { describe, expect, it } from 'vitest';

import type { StorageDriver } from '../driver';

/** Collect a Readable into a Buffer. */
export async function drain(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

export function driverContract(name: string, make: () => StorageDriver): void {
  describe(`${name} (driver contract)`, () => {
    it('saves and reads back the exact bytes', async () => {
      const body = Buffer.from('hello world');
      await make().save('a.txt', body, 'text/plain');
      expect(await make().read('a.txt')).toEqual(body);
    });

    it('streams the bytes via getStream', async () => {
      const body = Buffer.from('streamed content');
      await make().save('s.bin', body, 'application/octet-stream');
      const stream = await make().getStream('s.bin');
      expect(await drain(stream)).toEqual(body);
    });

    it('reports existence correctly', async () => {
      expect(await make().exists('nope')).toBe(false);
      await make().save('yes', Buffer.from('x'), 'text/plain');
      expect(await make().exists('yes')).toBe(true);
    });

    it('overwrites an existing key', async () => {
      await make().save('k', Buffer.from('first'), 'text/plain');
      await make().save('k', Buffer.from('second'), 'text/plain');
      expect((await make().read('k')).toString()).toBe('second');
    });

    it('deletes, and delete is idempotent for a missing key', async () => {
      await make().save('d', Buffer.from('x'), 'text/plain');
      await make().delete('d');
      expect(await make().exists('d')).toBe(false);
      await expect(make().delete('d')).resolves.toBeUndefined(); // no throw
      await expect(make().delete('never-existed')).resolves.toBeUndefined();
    });

    it('getStream rejects for a missing key', async () => {
      await expect(make().getStream('ghost')).rejects.toBeTruthy();
    });

    it('creates nested key directories on save', async () => {
      await make().save('nested/deep/file.txt', Buffer.from('x'), 'text/plain');
      expect(await make().exists('nested/deep/file.txt')).toBe(true);
    });

    it('lists keys under a prefix (forward-slashed, recursive)', async () => {
      await make().save('reports/backup-1.dump', Buffer.from('a'), 'application/octet-stream');
      await make().save('reports/backup-2.dump', Buffer.from('b'), 'application/octet-stream');
      await make().save('other/x.txt', Buffer.from('c'), 'text/plain');

      const keys = (await make().list('reports')).sort();
      expect(keys).toEqual(['reports/backup-1.dump', 'reports/backup-2.dump']);
    });

    it('list returns an empty array for a missing prefix', async () => {
      expect(await make().list('does-not-exist')).toEqual([]);
    });
  });
}
