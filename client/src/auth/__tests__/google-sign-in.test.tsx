import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { GoogleSignIn } from '@/auth';
import { AuthLayout } from '@/components/layout/AuthLayout';

function providers(google: boolean) {
  return vi.spyOn(api, 'get').mockResolvedValue({ data: { google } });
}

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('GoogleSignIn', () => {
  it('shows nothing while the server says Google is off', async () => {
    const get = providers(false);
    const { container } = render(<GoogleSignIn />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/auth/providers'));
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing when the providers call fails (the form still works)', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue({ status: 0, message: 'offline' });
    const { container } = render(<GoogleSignIn />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a link to the start route when Google is on: a full-page redirect, same tab', async () => {
    providers(true);
    render(<GoogleSignIn />);
    const link = await screen.findByRole('link', { name: /continue with google/i });
    expect(link.getAttribute('href')).toBe('/auth/google/start');
    expect(link.getAttribute('target')).toBeNull(); // top-level already
  });

  it('opens a new tab from inside a frame (Google refuses to render in the preview iframe)', async () => {
    providers(true);
    const top = vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window);
    render(<GoogleSignIn />);
    const link = await screen.findByRole('link', { name: /continue with google/i });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    top.mockRestore();
  });

  it('is a link, not a button that sends anything: nothing is posted on render', async () => {
    providers(true);
    const post = vi.spyOn(api, 'post');
    render(<GoogleSignIn />);
    await screen.findByRole('link', { name: /continue with google/i });
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ['sign_in_disabled', /sign-in is turned off/i],
    ['domain_not_allowed', /not allowed to sign in here/i],
    ['invite_required', /ask the owner for an invite/i],
    ['app_blocked', /isn't available for this app/i],
    ['sign_in_failed', /did not work\. try again/i],
    ['anything_else', /did not work\. try again/i],
  ])('shows the message for ?google_error=%s', async (code, message) => {
    providers(true);
    window.history.replaceState(null, '', `/login?google_error=${code}`);
    render(<GoogleSignIn />);
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
  });

  it('a blocked app gives no reason and no "try again"', async () => {
    providers(true);
    window.history.replaceState(null, '', '/login?google_error=app_blocked');
    render(<GoogleSignIn />);
    const text = (await screen.findByRole('alert')).textContent ?? '';
    expect(text).toMatch(/isn't available for this app/i);
    expect(text).not.toMatch(/try again/i);
  });

  it('never prints the raw code from the address bar', async () => {
    providers(false);
    window.history.replaceState(null, '', '/login?google_error=%3Cb%3Ehi%3C%2Fb%3E');
    render(<GoogleSignIn />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toContain('<b>');
    expect(alert.querySelector('b')).toBeNull();
  });
});

describe('AuthLayout', () => {
  it('shows the Google block under the form by default', async () => {
    providers(true);
    render(
      <MemoryRouter>
        <AuthLayout title="Sign in">form</AuthLayout>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: /continue with google/i })).toBeTruthy();
  });

  it('leaves it out with google={false} (reset and confirm pages)', async () => {
    const get = providers(true);
    render(
      <MemoryRouter>
        <AuthLayout title="Choose a new password" google={false}>
          form
        </AuthLayout>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: /continue with google/i })).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
});
