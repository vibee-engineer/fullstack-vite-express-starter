import { AxiosError } from 'axios';
import { describe, expect, it } from 'vitest';

import { api } from '../api/client';

const failing = (code: string | undefined) =>
  api.get('/files', {
    adapter: async (config) => {
      throw new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, null, {
        status: 500,
        statusText: '',
        headers: {},
        config,
        data: { error: { message: 'Internal Server Error', code } },
      });
    },
  });

describe('api errors', () => {
  it('says what is wrong when a files route has no guard', async () => {
    await expect(failing('FILES_GUARD_MISSING')).rejects.toMatchObject({
      status: 500,
      code: 'FILES_GUARD_MISSING',
      message: 'Files are not set up correctly in this app.',
    });
  });

  it('keeps the server message for every other error', async () => {
    await expect(failing(undefined)).rejects.toMatchObject({ message: 'Internal Server Error' });
  });
});
