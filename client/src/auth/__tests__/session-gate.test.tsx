import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { publicOnly, requireSession, sessionQuery, Splash, useSession } from '@/auth';
import { queryClient } from '@/lib/query-client';

const USER = { id: 'u1', email: 'a@b.co', name: 'Ann', role: 'owner' as const };

function Shell() {
  const session = useSession();
  return (
    <div>
      <nav aria-label="Main">
        Menu for {session.status === 'signedIn' ? session.user.name : 'nobody'}
      </nav>
      <Outlet />
    </div>
  );
}

function makeRouter(initial = '/tasks') {
  return createMemoryRouter(
    [
      {
        hydrateFallbackElement: <Splash />,
        children: [
          { path: '/login', loader: publicOnly, element: <p>Login page</p> },
          {
            loader: requireSession,
            element: <Shell />,
            errorElement: <p>Something went wrong</p>,
            children: [
              { path: '/', element: <p>Home page</p> },
              { path: '/tasks', element: <p>Tasks page</p> },
            ],
          },
        ],
      },
    ],
    { initialEntries: [initial] },
  );
}

const mount = (router: ReturnType<typeof makeRouter>, strict = false) => {
  const tree = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
};

const getMock = () => vi.spyOn(api, 'get');
const signedIn = () => getMock().mockResolvedValue({ data: { user: USER } });
const signedOut = () => getMock().mockRejectedValue({ status: 401, message: 'no' });

const originalQueryDefaults = queryClient.getDefaultOptions();

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { ...originalQueryDefaults.queries, retry: false } });
});
afterEach(() => queryClient.setDefaultOptions(originalQueryDefaults));

it('while /me is pending: the splash shows, no nav label, no page', async () => {
  getMock().mockReturnValue(new Promise(() => {}));
  mount(makeRouter());
  await screen.findByRole('status', { name: 'Loading' });
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByText(/Menu for/)).not.toBeInTheDocument();
  expect(screen.queryByText('Tasks page')).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('200: the protected page renders, with the user', async () => {
  signedIn();
  mount(makeRouter());
  await screen.findByText('Tasks page');
  expect(screen.getByText('Menu for Ann')).toBeInTheDocument();
});

it('401: redirects to /login with from, and shows no chrome', async () => {
  signedOut();
  const router = makeRouter('/tasks?x=1');
  mount(router);
  await screen.findByText('Login page');
  expect(router.state.location.pathname).toBe('/login');
  expect(router.state.location.search).toBe(`?from=${encodeURIComponent('/tasks?x=1')}`);
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});

it('500: the error element renders, never chrome', async () => {
  getMock().mockRejectedValue({ status: 500, message: 'boom' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mount(makeRouter());
  await screen.findByText('Something went wrong');
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByText('Tasks page')).not.toBeInTheDocument();
});

it('publicOnly: signed in goes to from, or home; a foreign from is ignored', async () => {
  signedIn();
  const a = makeRouter('/login?from=%2Ftasks');
  const first = mount(a);
  await screen.findByText('Tasks page');
  expect(a.state.location.pathname).toBe('/tasks');
  first.unmount();

  const b = makeRouter('/login');
  const second = mount(b);
  await screen.findByText('Home page');
  second.unmount();

  const c = makeRouter('/login?from=%2F%2Fevil.example');
  mount(c);
  await screen.findByText('Home page');
  expect(c.state.location.pathname).toBe('/');
});

it('publicOnly: signed out stays on the login page', async () => {
  signedOut();
  mount(makeRouter('/login'));
  await screen.findByText('Login page');
});

it('StrictMode double-invoke never flashes the nav before /me resolves', async () => {
  let resolve!: (v: unknown) => void;
  getMock().mockReturnValue(new Promise((r) => (resolve = r)) as never);
  let released = false;
  let flashed = false;
  const { container } = mount(makeRouter(), true);
  const watch = () => {
    if (!released && container.querySelector('nav')) flashed = true;
  };
  const observer = new MutationObserver(watch);
  observer.observe(container, { childList: true, subtree: true });
  watch();
  await screen.findByRole('status', { name: 'Loading' });
  await act(async () => new Promise((r) => setTimeout(r, 50)));
  expect(flashed).toBe(false);
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  released = true;
  await act(async () => resolve({ data: { user: USER } }));
  await screen.findByText('Tasks page');
  observer.disconnect();
  expect(flashed).toBe(false);
});

it('sign-out then revalidate lands on /login', async () => {
  signedIn();
  const router = makeRouter();
  mount(router);
  await screen.findByText('Tasks page');
  queryClient.setQueryData(sessionQuery.queryKey, { status: 'signedOut' });
  await act(async () => {
    await router.revalidate();
  });
  await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  await screen.findByText('Login page');
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});
