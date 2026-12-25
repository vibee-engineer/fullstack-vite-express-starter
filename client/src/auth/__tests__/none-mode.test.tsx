import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { afterEach, expect, it, vi } from 'vitest';

// AUTH_MODE changes no route by itself: App renders exactly the tree it rendered
// before the session gate existed. The snapshot was recorded on that tree.
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: { get: vi.fn(() => new Promise(() => {})) },
}));
const setting = vi.hoisted(() => ({ mode: 'none' }));
vi.mock('@/config/site', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/site')>()),
  get AUTH_MODE() {
    return setting.mode;
  },
}));

async function renderApp() {
  window.history.pushState({}, '', '/');
  const { default: App } = await import('@/App');
  const { container } = render(
    <HelmetProvider>
      <QueryClientProvider client={new QueryClient()}>
        <App />
      </QueryClientProvider>
    </HelmetProvider>,
  );
  await screen.findAllByRole('navigation');
  return container.innerHTML;
}

afterEach(cleanup);

let inNoneMode = '';

it("'none' mode renders the same tree as before the session gate", async () => {
  inNoneMode = await renderApp();
  expect(inNoneMode).toMatchSnapshot();
});

it("'server' mode, the default, renders that tree too", async () => {
  setting.mode = 'server';
  expect(await renderApp()).toBe(inNoneMode);
});
