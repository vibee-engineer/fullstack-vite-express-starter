import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HelmetProvider } from 'react-helmet-async';
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { ForgotPasswordForm, takeFragmentToken } from '@/auth';
import { queryClient } from '@/lib/query-client';
import { ResetPasswordPage } from '@/pages/ResetPasswordPage';
import { VerifyEmailPage } from '@/pages/VerifyEmailPage';

const USER = { id: 'u1', email: 'a@b.co', name: 'Ann', role: 'owner' as const };

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('takeFragmentToken', () => {
  it('reads the token from the #fragment and clears the address bar', () => {
    const replaceState = vi.fn();
    const token = takeFragmentToken(
      { hash: '#token=abc%2Bdef', pathname: '/reset-password', search: '' } as Location,
      { state: null, replaceState } as unknown as History,
    );
    expect(token).toBe('abc+def');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/reset-password');
  });

  it('a ?token= query is NOT accepted (the link carries it in the fragment)', () => {
    const token = takeFragmentToken(
      { hash: '', pathname: '/reset-password', search: '?token=abc' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    );
    expect(token).toBe('');
  });
});

describe('ForgotPasswordForm', () => {
  it('posts the email and shows the same neutral message', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ok: true } });
    render(<ForgotPasswordForm />);
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co');
    await userEvent.click(screen.getByRole('button', { name: /email me a reset link/i }));
    await screen.findByRole('status');
    expect(post).toHaveBeenCalledWith('/auth/forgot-password', { email: 'a@b.co' });
    expect(screen.getByRole('status').textContent).toMatch(/if that address has an account/i);
  });

  it('shows a rate-limit error and lets the person try again', async () => {
    vi.spyOn(api, 'post').mockRejectedValue({ status: 429, message: 'Too many requests.' });
    render(<ForgotPasswordForm />);
    await userEvent.type(screen.getByLabelText('Email'), 'a@b.co');
    await userEvent.click(screen.getByRole('button', { name: /email me a reset link/i }));
    expect((await screen.findByRole('alert')).textContent).toBe('Too many requests.');
    expect(screen.getByRole('button', { name: /email me a reset link/i })).toBeEnabled();
  });
});

describe('ResetPasswordPage', () => {
  function mount(strict = false) {
    const router = createMemoryRouter(
      [
        { path: '/reset-password', element: <ResetPasswordPage /> },
        { path: '/', element: <p>Home page</p> },
        { path: '/login', element: <p>Login page</p> },
      ],
      { initialEntries: ['/reset-password'] },
    );
    const tree = (
      <HelmetProvider>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </HelmetProvider>
    );
    return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  }

  beforeEach(() => {
    queryClient.clear();
    window.history.replaceState(null, '', '/reset-password#token=tok_123');
  });

  it('sends the fragment token in the BODY, clears it from the URL, and signs the person in', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { user: USER } });
    mount();
    await userEvent.type(screen.getByLabelText('New password'), 'brand-new-pass');
    await userEvent.click(screen.getByRole('button', { name: /save password/i }));
    await screen.findByText('Home page');
    expect(post).toHaveBeenCalledWith('/auth/reset-password', {
      token: 'tok_123',
      password: 'brand-new-pass',
    });
    expect(window.location.hash).toBe('');
  });

  it('keeps the token through a StrictMode double render', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { user: USER } });
    mount(true);
    await userEvent.type(screen.getByLabelText('New password'), 'brand-new-pass');
    await userEvent.click(screen.getByRole('button', { name: /save password/i }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]?.[1]).toMatchObject({ token: 'tok_123' });
  });

  it('a dead link (410) says so and offers a way back', async () => {
    vi.spyOn(api, 'post').mockRejectedValue({ status: 410, message: 'gone' });
    mount();
    await userEvent.type(screen.getByLabelText('New password'), 'brand-new-pass');
    await userEvent.click(screen.getByRole('button', { name: /save password/i }));
    expect(await screen.findByText('This link has expired')).toBeTruthy();
    expect(screen.getByRole('link', { name: /back to sign in/i })).toBeTruthy();
  });

  it('opened with no token, it shows the expired state and never posts', async () => {
    window.history.replaceState(null, '', '/reset-password');
    const post = vi.spyOn(api, 'post');
    mount();
    expect(await screen.findByText('This link has expired')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses a short password before calling the server', async () => {
    const post = vi.spyOn(api, 'post');
    mount();
    const input = screen.getByLabelText('New password');
    input.removeAttribute('minlength'); // jsdom enforces it on submit; prove our own check too
    await userEvent.type(input, 'short');
    await userEvent.click(screen.getByRole('button', { name: /save password/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/at least 8/);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('VerifyEmailPage', () => {
  function mount(strict = false) {
    const router = createMemoryRouter(
      [
        { path: '/verify-email', element: <VerifyEmailPage /> },
        { path: '/login', element: <p>Login page</p> },
      ],
      { initialEntries: ['/verify-email'] },
    );
    const tree = (
      <HelmetProvider>
        <RouterProvider router={router} />
      </HelmetProvider>
    );
    return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  }

  beforeEach(() => {
    window.history.replaceState(null, '', '/verify-email#token=vtok_1');
  });

  it('spends nothing on load; the button posts the fragment token in the BODY and clears the URL', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ok: true } });
    mount();
    expect(post).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
    await userEvent.click(screen.getByRole('button', { name: /confirm my email/i }));
    expect((await screen.findByRole('status')).textContent).toMatch(/you can sign in now/i);
    expect(post).toHaveBeenCalledWith('/auth/verify-email', { token: 'vtok_1' });
  });

  it('keeps the token through a StrictMode double render', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { ok: true } });
    mount(true);
    await userEvent.click(screen.getByRole('button', { name: /confirm my email/i }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]?.[1]).toEqual({ token: 'vtok_1' });
  });

  it('a dead link (410) says so and offers a way back', async () => {
    vi.spyOn(api, 'post').mockRejectedValue({ status: 410, message: 'gone' });
    mount();
    await userEvent.click(screen.getByRole('button', { name: /confirm my email/i }));
    expect(await screen.findByText('This link has expired')).toBeTruthy();
    expect(screen.getByRole('link', { name: /back to sign in/i })).toBeTruthy();
  });

  it('another failure shows the message and lets the person try again', async () => {
    vi.spyOn(api, 'post').mockRejectedValue({ status: 500, message: 'Server trouble.' });
    mount();
    await userEvent.click(screen.getByRole('button', { name: /confirm my email/i }));
    expect((await screen.findByRole('alert')).textContent).toBe('Server trouble.');
    expect(screen.getByRole('button', { name: /confirm my email/i })).toBeEnabled();
  });

  it('opened with no token it shows the expired state and never posts', async () => {
    window.history.replaceState(null, '', '/verify-email');
    const post = vi.spyOn(api, 'post');
    mount();
    expect(await screen.findByText('This link has expired')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });
});
