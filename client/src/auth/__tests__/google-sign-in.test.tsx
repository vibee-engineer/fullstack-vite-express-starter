import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';

import { GOOGLE_SIGN_IN_COPY } from '@shared/googleSignIn';

import { api } from '@/api/client';
import { GoogleSignIn } from '@/auth';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { queryClient } from '@/lib/query-client';
import { SESSION_KEY } from '../session';

function providers(google: boolean) {
  return vi.spyOn(api, 'get').mockResolvedValue({ data: { google } });
}

/** GoogleSignIn needs a router (it navigates home once the session shows up). */
function renderBlock(ui = <GoogleSignIn />) {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <Routes>
        <Route path="/login" element={ui} />
        <Route path="/" element={<p>home page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const USER = { id: 'u1', email: 'a@b.co', name: 'Ann', role: 'owner' as const };

beforeEach(() => queryClient.clear());
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('GoogleSignIn', () => {
  it('shows nothing while the server says Google is off', async () => {
    const get = providers(false);
    const { container } = renderBlock();
    await waitFor(() => expect(get).toHaveBeenCalledWith('/auth/providers'));
    await waitFor(() => expect(container.querySelector('[data-testid]')).toBeNull());
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.textContent).toBe(''); // collapsed: nothing reserved either
  });

  it('shows nothing when the providers call fails (the form still works)', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValue({ status: 0, message: 'offline' });
    const { container } = renderBlock();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('[data-testid]')).toBeNull());
    expect(container.textContent).toBe('');
  });

  it('shows a link to the start route when Google is on: a full-page redirect, same tab', async () => {
    providers(true);
    renderBlock();
    const link = await screen.findByRole('link', { name: /continue with google/i });
    expect(link.getAttribute('href')).toBe('/auth/google/start');
    expect(link.getAttribute('target')).toBeNull(); // top-level already
  });

  it('opens a new tab from inside a frame (Google refuses to render in the preview iframe)', async () => {
    providers(true);
    const top = vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window);
    renderBlock();
    const link = await screen.findByRole('link', { name: /continue with google/i });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    top.mockRestore();
  });

  it('is a link, not a button that sends anything: nothing is posted on render', async () => {
    providers(true);
    const post = vi.spyOn(api, 'post');
    renderBlock();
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
    renderBlock();
    expect((await screen.findByRole('alert')).textContent).toMatch(message);
  });

  it('a blocked app gives no reason and no "try again"', async () => {
    providers(true);
    window.history.replaceState(null, '', '/login?google_error=app_blocked');
    renderBlock();
    const text = (await screen.findByRole('alert')).textContent ?? '';
    expect(text).toMatch(/isn't available for this app/i);
    expect(text).not.toMatch(/try again/i);
  });

  it('never prints the raw code from the address bar', async () => {
    providers(false);
    window.history.replaceState(null, '', '/login?google_error=%3Cb%3Ehi%3C%2Fb%3E');
    renderBlock();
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

// ── DR4 and DR5: the page's states ───────────────────────────────────────────

/** Answer GET /auth/providers from `providersAnswer`, and GET /auth/me from `me`. */
function mockApi(providersAnswer: unknown, me: () => Promise<unknown> = () => Promise.reject()) {
  return vi.spyOn(api, 'get').mockImplementation(((url: string) => {
    if (url === '/auth/providers') return providersAnswer;
    if (url === '/auth/me') return me();
    return Promise.reject(new Error(`unexpected GET ${url}`));
  }) as never);
}
const answer = (google: boolean) => Promise.resolve({ data: { google } });
const signedIn = () => Promise.resolve({ data: { user: USER } });
const signedOut = () => Promise.reject({ status: 401, message: 'Authentication required.' });
const meCalls = (get: ReturnType<typeof mockApi>) =>
  get.mock.calls.filter(([url]) => url === '/auth/me').length;

/** Inside the preview iframe: the page's `top` is not itself. */
const inFrame = () => vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window);

/** Click the link without letting jsdom try to navigate (it cannot). */
async function clickGoogle() {
  const link = await screen.findByRole('link', { name: /continue with google/i });
  link.addEventListener('click', (e) => e.preventDefault());
  await userEvent.click(link);
  return link;
}
const comeBack = () => act(async () => void window.dispatchEvent(new Event('focus')));

describe('touch target (design review)', () => {
  it('Continue with Google is 44px tall (h-11, not the Button default h-10), and so is its reserved space', async () => {
    let release!: () => void;
    const pending = new Promise((resolve) => {
      release = () => resolve({ data: { google: true } });
    });
    mockApi(pending);
    renderBlock();
    const ghost = screen
      .getByTestId('google-signin-placeholder')
      .querySelector('span.invisible') as HTMLElement;
    expect(ghost.classList.contains('h-11')).toBe(true);
    expect(ghost.classList.contains('h-10')).toBe(false);
    release();
    const button = await screen.findByRole('link', { name: /Continue with Google/ });
    expect(button.classList.contains('h-11')).toBe(true);
    expect(button.classList.contains('h-10')).toBe(false);
  });
});

describe('while Google is being checked (DR4)', () => {
  it('reserves the button’s space, with nothing to read, click or focus, then swaps it for the button', async () => {
    let release!: () => void;
    const pending = new Promise((resolve) => {
      release = () => resolve({ data: { google: true } });
    });
    mockApi(pending);
    renderBlock(<GoogleSignIn separated />);

    const placeholder = screen.getByTestId('google-signin-placeholder');
    expect(placeholder.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('link')).toBeNull();
    expect(placeholder.textContent?.replace(/\u00a0/g, '')).toBe(''); // no words in the ghost
    const ghostButton = placeholder.querySelector('span.invisible.h-11') as HTMLElement;
    expect(ghostButton).not.toBeNull(); // same height class as the real button (44px)
    const reservedRows = placeholder.children.length;

    release();
    const link = await screen.findByRole('link', { name: /continue with google/i });
    expect(screen.queryByTestId('google-signin-placeholder')).toBeNull();
    // the real button carries exactly the ghost's classes, minus "invisible": no height change
    const tokens = (el: Element) => [...el.classList].filter((c) => c !== 'invisible').sort();
    expect(tokens(link)).toEqual(tokens(ghostButton));
    // and the block has the same rows (rule, button, note), so nothing below it moves
    expect(link.closest('div.space-y-4')?.children.length).toBe(reservedRows);
  });

  it('collapses entirely when the answer is off, and when the call fails', async () => {
    mockApi(answer(false));
    const off = renderBlock();
    await waitFor(() => expect(off.container.textContent).toBe(''));
    expect(screen.queryByTestId('google-signin-placeholder')).toBeNull();
    off.unmount();

    mockApi(Promise.reject({ status: 0, message: 'offline' }));
    const failed = renderBlock();
    await waitFor(() => expect(failed.container.textContent).toBe(''));
    expect(screen.queryByTestId('google-signin-placeholder')).toBeNull();
  });
});

describe('the line under the button (DR5)', () => {
  const NOTE = GOOGLE_SIGN_IN_COPY.handledBy;

  it('is there with the button, and only then', async () => {
    let release!: () => void;
    mockApi(
      new Promise((resolve) => {
        release = () => resolve({ data: { google: true } });
      }),
    );
    renderBlock();
    expect(screen.queryByText(NOTE)).toBeNull(); // pending: its space is reserved, with no words
    release();
    await screen.findByRole('link', { name: /continue with google/i });
    expect(screen.getByText(NOTE)).toBeTruthy();
  });

  it('is not there when Google is off', async () => {
    mockApi(answer(false));
    const { container } = renderBlock();
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe('inside the preview frame, after the new tab (DR4)', () => {
  it('says to finish in the new tab once the button is clicked, and not before', async () => {
    inFrame();
    mockApi(answer(true));
    renderBlock();
    await screen.findByRole('link', { name: /continue with google/i });
    expect(screen.queryByRole('status')).toBeNull();

    const link = await clickGoogle();
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.getByRole('status').textContent).toContain(GOOGLE_SIGN_IN_COPY.finishInNewTab);
    expect(screen.queryByText(GOOGLE_SIGN_IN_COPY.openApp)).toBeNull(); // no fallback yet
  });

  it('goes to / when the window gets focus back and the session is there', async () => {
    inFrame();
    const get = mockApi(answer(true), signedIn);
    renderBlock();
    await clickGoogle();
    await comeBack();
    expect(await screen.findByText('home page')).toBeTruthy();
    expect(meCalls(get)).toBe(1); // the app's own session probe, one call
  });

  it('does the same when the tab becomes visible again', async () => {
    inFrame();
    const get = mockApi(answer(true), signedIn);
    renderBlock();
    await clickGoogle();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByText('home page')).toBeTruthy();
    expect(meCalls(get)).toBe(1);
  });

  it('does not look when the tab is hidden, or before the button was clicked', async () => {
    inFrame();
    const get = mockApi(answer(true), signedIn);
    renderBlock();
    await screen.findByRole('link', { name: /continue with google/i });
    await comeBack(); // never clicked
    expect(meCalls(get)).toBe(0);
    await clickGoogle();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(meCalls(get)).toBe(0);
  });

  it('still nobody signed in (401): says so, with a link to open the app in its own tab', async () => {
    inFrame();
    const get = mockApi(answer(true), signedOut);
    renderBlock();
    await clickGoogle();
    await comeBack();
    expect(
      await screen.findByText(GOOGLE_SIGN_IN_COPY.stillSignedOut, { exact: false }),
    ).toBeTruthy();
    const open = screen.getByRole('link', { name: GOOGLE_SIGN_IN_COPY.openApp });
    expect(open.getAttribute('href')).toBe(window.location.origin);
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toContain('noopener');
    expect(screen.getByRole('status').textContent).toContain(GOOGLE_SIGN_IN_COPY.finishInNewTab);
    expect(screen.queryByText('home page')).toBeNull();
    expect(meCalls(get)).toBe(1);
  });

  it('a check that fails (server down) is not "signed in": same fallback, no navigation', async () => {
    inFrame();
    mockApi(answer(true), () => Promise.reject({ status: 503, message: 'down' }));
    renderBlock();
    await clickGoogle();
    await comeBack();
    expect(await screen.findByRole('link', { name: GOOGLE_SIGN_IN_COPY.openApp })).toBeTruthy();
    expect(screen.queryByText('home page')).toBeNull();
  });

  it('a later return that finds the session still goes home', async () => {
    inFrame();
    let answerNow: () => Promise<unknown> = signedOut;
    mockApi(answer(true), () => answerNow());
    renderBlock();
    await clickGoogle();
    await comeBack();
    await screen.findByRole('link', { name: GOOGLE_SIGN_IN_COPY.openApp });
    answerNow = signedIn;
    await comeBack();
    expect(await screen.findByText('home page')).toBeTruthy();
  });

  it('asks the server again, even though the app cached "signed out" a moment ago', async () => {
    inFrame();
    queryClient.setQueryData(SESSION_KEY, { status: 'signedOut' }); // what the sign-in page's loader left
    const get = mockApi(answer(true), signedIn);
    renderBlock();
    await clickGoogle();
    await comeBack();
    expect(await screen.findByText('home page')).toBeTruthy();
    expect(meCalls(get)).toBe(1);
  });

  it('two quick focus events are one probe (the query layer shares the in-flight request)', async () => {
    inFrame();
    let finish!: () => void;
    const get = mockApi(
      answer(true),
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ data: { user: USER } });
        }),
    );
    renderBlock();
    await clickGoogle();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(meCalls(get)).toBe(1);
    await act(async () => finish());
    expect(await screen.findByText('home page')).toBeTruthy();
  });

  it('stops listening when the page goes away', async () => {
    inFrame();
    const get = mockApi(answer(true), signedIn);
    const view = renderBlock();
    await clickGoogle();
    view.unmount();
    await comeBack();
    expect(meCalls(get)).toBe(0);
  });
});

describe('on its own page, not in a frame', () => {
  it('a click shows no waiting message and never starts looking', async () => {
    const get = mockApi(answer(true), signedIn);
    renderBlock();
    const link = await clickGoogle();
    expect(link.getAttribute('target')).toBeNull(); // a full-page redirect
    expect(screen.queryByRole('status')).toBeNull();
    await comeBack();
    expect(meCalls(get)).toBe(0);
  });
});
