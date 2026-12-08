import { createBrowserRouter, RouterProvider, Outlet } from 'react-router-dom';
import { Toaster } from '@/components/ui/toaster';

import { AppShell } from '@/components/layout/AppShell';
import { HomePage } from '@/pages/HomePage';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { ResetPasswordPage } from '@/pages/ResetPasswordPage';
import { VerifyEmailPage } from '@/pages/VerifyEmailPage';
import { RouteErrorPage } from '@/pages/RouteErrorPage';
import { TasksPage } from '@/pages/TasksPage';

/**
 * Route table. Authenticated pages are children of the AppShell layout route
 * (AppShell composes the shell from LAYOUT in @/config/site). PUBLIC routes
 * (sign in / sign up / marketing) go OUTSIDE this layout route and use
 * AuthLayout — see @/components/layout/AuthLayout — so a signed-out user is
 * never shown a sidebar full of links that 401.
 *
 * The `errorElement` catches thrown responses (React Router v7 error boundary
 * semantics) so a bad fetch inside a loader doesn't blank the whole app.
 */
const router = createBrowserRouter([
  // Public: the page the password-reset email opens. Outside the AppShell layout.
  { path: '/reset-password', element: <ResetPasswordPage />, errorElement: <RouteErrorPage /> },
  // Public: the page the email-verification link opens (dormant unless AUTH_REQUIRE_VERIFIED_EMAIL is on).
  { path: '/verify-email', element: <VerifyEmailPage />, errorElement: <RouteErrorPage /> },
  {
    element: (
      <AppShell>
        <Outlet />
      </AppShell>
    ),
    errorElement: (
      <AppShell>
        <RouteErrorPage />
      </AppShell>
    ),
    children: [
      { path: '/', element: <HomePage /> },
      // Reference CRUD vertical — delete once you have real resources.
      { path: '/tasks', element: <TasksPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);

/*
 * Sign-in (AUTH_MODE 'demo' or 'server' in @/config/site): protect the layout
 * route with the session loader and give the root a neutral splash, so nothing
 * of the app renders until we know who is signed in. Import from '@/auth' only.
 *
 * Errors: a failed session check (/me answers 500) must show a plain error
 * page, never the app's menu. So the root, /login and the guarded layout each
 * get a bare <RouteErrorPage /> (no AppShell); page errors keep the shell
 * through a pathless child route that renders inside AppShell's <Outlet />.
 *
 *   import { publicOnly, requireSession, Splash } from '@/auth';
 *
 *   const router = createBrowserRouter([
 *     {
 *       hydrateFallbackElement: <Splash />, // shown while the first loader runs
 *       errorElement: <RouteErrorPage />,
 *       children: [
 *         {
 *           path: '/login',
 *           loader: publicOnly,
 *           element: <LoginPage />,
 *           errorElement: <RouteErrorPage />,
 *         },
 *         {
 *           loader: requireSession, // signed out -> /login?from=...
 *           element: (
 *             <AppShell>
 *               <Outlet />
 *             </AppShell>
 *           ),
 *           errorElement: <RouteErrorPage />, // the session check failed: no shell
 *           children: [
 *             {
 *               errorElement: <RouteErrorPage />, // a page crashed: shell stays
 *               children: [{ path: '/', element: <HomePage /> }],
 *             },
 *           ],
 *         },
 *       ],
 *     },
 *   ]);
 *
 * After sign-in or sign-out call the one helper: `useSetSession()` from '@/auth'.
 */

export default function App() {
  return (
    <>
      <RouterProvider router={router} />
      <Toaster position="top-right" richColors closeButton />
    </>
  );
}
