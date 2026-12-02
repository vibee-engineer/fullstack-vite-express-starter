import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { expect, it, vi } from 'vitest';

// AUTH_MODE 'none' (the default): App renders exactly the tree it rendered
// before the session gate existed. The snapshot was recorded on that tree.
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api: { get: vi.fn(() => new Promise(() => {})) },
}));

it("'none' mode renders the same tree as before the session gate", async () => {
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
  expect(container.innerHTML).toMatchSnapshot();
});
