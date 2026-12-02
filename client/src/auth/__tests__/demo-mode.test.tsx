import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { queryClient } from '@/lib/query-client';

vi.mock('@/config/site', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/site')>()),
  AUTH_MODE: 'demo',
}));

import { requireSession, sessionQuery } from '@/auth';
import { setDemoSignedOut } from '../demo';

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
});
afterEach(() => localStorage.clear());

const ctx = (path: string) =>
  ({ request: new Request(`http://localhost${path}`), params: {} }) as never;

it("'demo' never fetches: signed in by default", async () => {
  const get = vi.spyOn(api, 'get');
  await expect(requireSession(ctx('/tasks'))).resolves.toBeNull();
  const session = queryClient.getQueryData(sessionQuery.queryKey);
  expect(session).toMatchObject({ status: 'signedIn', user: { id: 'demo-user' } });
  expect(get).not.toHaveBeenCalled();
});

it("'demo' signed-out flag redirects to /login and still never fetches", async () => {
  const get = vi.spyOn(api, 'get');
  setDemoSignedOut(true);
  const thrown = await requireSession(ctx('/tasks')).catch((e) => e);
  expect(thrown).toBeInstanceOf(Response);
  expect(thrown.headers.get('Location')).toBe(`/login?from=${encodeURIComponent('/tasks')}`);
  expect(get).not.toHaveBeenCalled();
});
