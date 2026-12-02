import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { HelmetProvider } from 'react-helmet-async';

import { publicOnly, requireSession, Splash, useSession, useSetSession } from '@/auth';
import { AppShell } from '@/components/layout/AppShell';
import { queryClient } from '@/lib/query-client';
import { RouteErrorPage } from '@/pages/RouteErrorPage';

const USER = { id: 'u1', email: 'a@b.co', name: 'Ann', role: 'owner' as const };

/** Shows the signed-in user, to prove useSession() inside a guarded page. */
function Who() {
  const session = useSession();
  const setSession = useSetSession();
  return (
    <>
      <p>{session.status === 'signedIn' ? `Hello ${session.user.name}` : 'nobody'}</p>
      <button onClick={() => void setSession({ status: 'signedOut' })}>Sign out</button>
    </>
  );
}

function Login() {
  const setSession = useSetSession();
  return (
    <button onClick={() => void setSession({ status: 'signedIn', user: USER })}>Sign in</button>
  );
}

/** Exactly the shape documented in App.tsx, with the real shell and error page. */
function makeRouter(initial = '/tasks') {
  return createMemoryRouter(
    [
      {
        hydrateFallbackElement: <Splash />,
        errorElement: <RouteErrorPage />,
        children: [
          {
            path: '/login',
            loader: publicOnly,
            element: <Login />,
            errorElement: <RouteErrorPage />,
          },
          {
            loader: requireSession,
            element: (
              <AppShell>
                <Outlet />
              </AppShell>
            ),
            errorElement: <RouteErrorPage />,
            children: [
              {
                errorElement: <RouteErrorPage />,
                children: [
                  { path: '/', element: <p>Home page</p> },
                  { path: '/tasks', element: <Who /> },
                  {
                    path: '/crash',
                    element: <p>never</p>,
                    loader: () => {
                      throw new Error('page crashed');
                    },
                  },
                ],
              },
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
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </HelmetProvider>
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
  await act(async () => new Promise((r) => setTimeout(r, 50))); // let a wrongly-released route render
  expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByText(/Menu for/)).not.toBeInTheDocument();
  expect(screen.queryByText('Hello Ann')).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('200: the protected page renders, with the user', async () => {
  signedIn();
  mount(makeRouter());
  await screen.findByText('Hello Ann');
  expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0);
});

it('401: redirects to /login with from, and shows no chrome', async () => {
  signedOut();
  const router = makeRouter('/tasks?x=1');
  mount(router);
  await screen.findByRole('button', { name: 'Sign in' });
  expect(router.state.location.pathname).toBe('/login');
  expect(router.state.location.search).toBe(`?from=${encodeURIComponent('/tasks?x=1')}`);
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});

it('500: the error element renders, never chrome', async () => {
  getMock().mockRejectedValue({ status: 500, message: 'boom' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mount(makeRouter());
  await screen.findByRole('heading', { name: 'Something went wrong' });
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.queryByText('Hello Ann')).not.toBeInTheDocument();
});

it('publicOnly: signed in goes to from, or home', async () => {
  signedIn();
  const a = makeRouter('/login?from=%2Ftasks');
  const first = mount(a);
  await screen.findByText('Hello Ann');
  expect(a.state.location.pathname).toBe('/tasks');
  first.unmount();

  const b = makeRouter('/login');
  mount(b);
  await screen.findByText('Home page');
});

it.each([
  ['//evil.example', '%2F%2Fevil.example'],
  ['/<tab>/evil.example', '%2F%09%2Fevil.example'],
  ['/<newline>/evil.example', '%2F%0A%2Fevil.example'],
  ['https://evil.example', 'https%3A%2F%2Fevil.example'],
  ['/\\evil.example', '%2F%5Cevil.example'],
])('publicOnly: a foreign from (%s) is ignored and lands home', async (_label, encoded) => {
  signedIn();
  const router = makeRouter(`/login?from=${encoded}`);
  mount(router);
  await screen.findByText('Home page');
  expect(router.state.location.pathname).toBe('/');
});

it('publicOnly: /me 500 shows the plain error page, never chrome', async () => {
  getMock().mockRejectedValue({ status: 500, message: 'boom' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mount(makeRouter('/login'));
  await screen.findByRole('heading', { name: 'Something went wrong' });
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});

it('a crashing page keeps the shell (pathless child error element)', async () => {
  signedIn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mount(makeRouter('/crash'));
  await screen.findByRole('heading', { name: 'Something went wrong' });
  expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0);
});

it('publicOnly: signed out stays on the login page', async () => {
  signedOut();
  mount(makeRouter('/login'));
  await screen.findByRole('button', { name: 'Sign in' });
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
  await screen.findByText('Hello Ann');
  observer.disconnect();
  expect(flashed).toBe(false);
});

it('sign-out clears every cached query, then lands on /login', async () => {
  signedIn();
  const router = makeRouter();
  mount(router);
  await screen.findByText('Hello Ann');
  queryClient.setQueryData(['tasks'], [{ id: 't1', title: "Ann's private task" }]);
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  await screen.findByRole('button', { name: 'Sign in' });
  expect(queryClient.getQueryData(['tasks'])).toBeUndefined();
  expect(queryClient.getQueryData(['session'])).toEqual({ status: 'signedOut' });
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});

it('sign-in sets the session and leaves the login page', async () => {
  signedOut();
  const router = makeRouter('/login');
  mount(router);
  await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  await screen.findByText('Home page');
  expect(router.state.location.pathname).toBe('/');
});
