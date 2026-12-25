# API Contracts

> The agent updates this file BEFORE writing any backend code. Every new
> resource gets an entry here first, then routes/services/db, then the client
> hook. This keeps client + server + shared zod schemas in lockstep.

## Endpoints

<!-- METHOD path -> summary. Example:
- `GET /api/health` — liveness probe, returns `{ status: 'ok', timestamp }`
- `POST /api/users` — create user, body = `CreateUserSchema` (see shared/src/schemas.ts)
-->

- `GET /api/health` — liveness probe (process is up; does not check the database), returns `{ status: 'ok', timestamp }`.
- `POST /api/auth/register` — body `{ email, password, name? }`. 201 `{ user }` + session cookie; 409 if the email exists; 403 `INVITE_REQUIRED` ("Ask the owner for an invite.") when the app is invite-only and Google sign-in is on (for every address, the builder's included: a password form proves nothing, so the builder signs in with Google); 429 `RATE_LIMITED` after `AUTH_RATE_LIMIT` (default 10) failed attempts per IP in 15 min. The first account that can sign in is `owner`; every later sign-up is `staff` (the password-less seed profile does not count). With "Continue with Google" on (all three `FDEV_AUTH_*` set), every new account is `staff`, whoever signs up first; an account becomes `owner` only once its address is proven (Google sign-in, a verify-email link or a completed password reset) and is `FDEV_OWNER_EMAIL` or `FDEV_OWNER_GOOGLE_EMAIL`. The rule is `roleForNewUser` and `grantOwnerIfProven` in `server/src/services/auth/index.ts`.
- `POST /api/auth/login` — body `{ email, password }`. 200 `{ user }` + session cookie, or 401; 429 `RATE_LIMITED` as for register (successful logins never count).
- `POST /api/auth/logout` — 204, always clears the cookie.
- `GET /api/auth/me` — 200 `{ user }` or 401. The client's "am I signed in?" probe.
- `POST /api/auth/forgot-password` — body `{ email }`. ALWAYS 202 `{ ok: true }`, whether or not the address has an account, so it cannot be used to find out who does. Emails a single-use link (60 minutes) to `APP_URL` (never a request header) with the token in the `#fragment`. Limits: `EMAIL_RATE_LIMIT` (default 10) requests per IP in 15 min counting every request (429), plus one email per address per 60 s and 5 per hour (over the limit: same 202, nothing sent). Needs a sending provider (`EMAIL_DRIVER=resend`); on the log driver the link is printed in the server log outside production only.
- `POST /api/auth/reset-password` — body `{ token, password }` (same password rule as register). 200 `{ user }` + a new session cookie, or 410 `RESET_LINK_INVALID` (unknown, used or expired), 400 on a bad body; failures count toward `AUTH_RATE_LIMIT`. Signs the account out everywhere else, kills its other reset links, and mails the address "your password was changed" (no link).
- `POST /api/auth/verify-email` — body `{ token }` (from the emailed link's `#fragment`). 200 `{ ok: true }` or 410 `VERIFY_LINK_INVALID`. The page the link opens is the client's `/verify-email` (a button posts the token; nothing is spent on load). **Dormant:** only used when `AUTH_REQUIRE_VERIFIED_EMAIL=1`. With it on, register emails the link and answers 201 `{ user, verificationRequired: true }` with NO session cookie, and login answers 403 `EMAIL_NOT_VERIFIED` for a right password on an unconfirmed address. Off (the default): register sends no email and login is never gated. A completed password reset also confirms the address.
- `POST /api/auth/resend-verification` — body `{ email }`. ALWAYS 202; same limits as forgot-password; sends only to an existing, unconfirmed address.
- `GET /api/auth/providers` — 200 `{ google: boolean }`. Public. `google` is true only when all three of `FDEV_AUTH_URL`, `FDEV_AUTH_APP_ID` and `FDEV_AUTH_APP_SECRET` are set; the sign-in page shows "Continue with Google" from it.
- `GET /auth/google/start` — **not under `/api`** (nginx and Vite forward `/auth/google` to Express). 302 to the Founding Dev broker's authorize URL with a fresh `state` and PKCE challenge; the verifier rides in a 10-minute httpOnly `fdev_google_flow` cookie (Lax, path `/auth/google`). 404 when Google sign-in is off.
- `GET /auth/google/callback` — the broker's return path (`<app origin>/auth/google/callback`). Checks `state` against the flow cookie (cleared on every call, so a URL cannot be replayed), spends the code at the broker's `POST /api/app-auth/token`, then `googleLink.signInWithGoogle` finds or creates the user. Success: session cookie + 302 `/`. Failure: 302 `/login?google_error=<code>` with `sign_in_disabled`, `domain_not_allowed`, `invite_required` (invite-only, no row for this address), `app_blocked` ("Sign-in isn't available for this app.": no reason and no "try again"; the broker refused a blocked app, whether as `?error=app_blocked` or as a `/token` refusal) or `sign_in_failed` (anything else, including every other `/token` refusal). The sign-in page (`AuthLayout`, `google` prop) shows the message. The `redirect_uri` is built from the host the person is on (MD-0011): the first `X-Forwarded-Host`, else `Host`, as `https://<host>/auth/google/callback` (`http` for `localhost` and loopback; a host that is not a plain `hostname[:port]`, or a local host in production, falls back to `APP_URL`/`ALLOWED_ORIGIN`). `/start` keeps that origin in the flow cookie so the callback redeems with the identical URI; the cookie is host-only. A forged host is harmless: the broker accepts a `redirect_uri` only on this app's own hosts. Emails still use `APP_URL`, never the request. 404 when off.
- `POST /auth/google/preview-test` — **preview only** (MD-0023, MD-0024); not under `/api`. The agent's `sign_in_to_preview` calls it **server side** to sign in as the broker's fake test person (`preview-test-user@example.invalid`) on a Google-only app, with no Google click. The guard is a secret, not the network: it answers only a request whose `X-Fdev-Preview-Test` header equals `FDEV_PREVIEW_TEST_TOKEN` (constant-time compare). The platform puts that variable (32 random bytes; anything under 32 characters counts as unset) in the **preview env only**, never in a published app's. Without the variable, with Google sign-in off, with a missing or wrong header, or with any method but POST, it is a plain 404, so a published app has no such route and a guesser learns nothing. Loopback and `X-Forwarded-*` are deliberately not checked: nginx and the Vite proxy make outside requests look local. On success: 200 `{ user }` (the same shape as `/api/auth/login`) plus the `session` cookie; no redirect, since the caller copies the cookie into its browser session. The app calls the broker's `POST /api/app-auth/preview-test-sign-in { app_id, app_secret }` (the secret only ever in that body) and hands the identity to the same `googleLink.signInWithGoogle` as a real sign-in. When the broker refuses, or cannot be reached, the answer is 502 `{ error: { code, message } }` where `code` is the broker's own refusal if it is one of `preview_only` (403, the app is published), `invalid_client`, `sign_in_disabled`, `app_blocked`, `temporarily_unavailable` (the allow-list is `BROKER_REFUSAL_CODES` in `shared/src/googleSignIn.ts`), so the agent can say why; any other broker code, a body that is not a code, a user-step failure, and an unreachable broker are all `sign_in_failed` (`temporarily_unavailable` only when the broker itself says so). A broker code is never echoed raw, and only the broker's code is logged. On an **invite-only** app the route first adds the test person a row (`staff`, no password; an existing row is reused), so it gets in (D20, lead-b-D-0005). That is the only place the app invites on someone's behalf: a Google sign-in or a registration by anyone else is still refused. The request logger redacts the header.
- **Who may sign in (D15, MD-0006).** Invite-only is the app's own setting, never an env var: `anyone` with a Google account (the default) or `invite_only`. **Build-time default:** `SIGN_IN_ACCESS_DEFAULT` in `server/src/services/auth/access.ts`, values `'anyone'` | `'invite_only'` (the list is `SIGN_IN_ACCESS` in `shared/src/schemas/auth.ts`); the agent edits that one line when the builder asks for invite-only. Once the owner changes it (the stored `AppSetting` row `signInAccess`), the stored value wins; an unreadable stored value is the default. It only applies while Google sign-in is on (the builder's addresses are known only then). Under `invite_only`, a new row is made only for the builder's addresses (`FDEV_OWNER_EMAIL`, `FDEV_OWNER_GOOGLE_EMAIL`) and only through Google sign-in, which proves them; anyone who already has a row (an invite, or an account made earlier) still signs in, and `POST /api/auth/register` answers 403 `INVITE_REQUIRED`. An invited person signs in with Google, or sets a first password by reset email.
- `GET /api/auth/access` — owner only (401 signed out, 403 staff). 200 `{ access: 'anyone' | 'invite_only' }`.
- `PUT /api/auth/access` — owner only. Body `{ access }`. 200 `{ access }`, 400 for any other value.
- `POST /api/auth/invites` — owner only. Body `{ email }`. 201 `{ invite: { email } }`: a `staff` user row with no password. 409 `EMAIL_TAKEN` when the address already has a row (account or invite), 400 for a bad address. There are no list or delete endpoints; the admin page's member list is the app's own.
- `GET /api/tasks` — list the caller's tasks plus shared (`ownerId: null`) ones. Query = `TaskListQuerySchema` (`status?`, `q?` case-insensitive search over title + description, `sort` = `createdAt | title` default `createdAt`, `dir` = `asc | desc` default `desc`, `limit` default 50, max 100, `cursor?`). Returns `TaskListSchema` = `{ items, total, nextCursor }`; pass `nextCursor` back as `?cursor=` for the next page (`null` on the last page).
- `GET /api/tasks/:id` — one task, or 404 `TASK_NOT_FOUND` (also for another user's task: never 403, so ids cannot be probed).
- `POST /api/tasks` — create. Body = `CreateTaskSchema`. Returns 201 + `TaskSchema`; `ownerId` is the signed-in user, or `null` when anonymous.
- `PATCH /api/tasks/:id` — partial update. Body = `UpdateTaskSchema` (≥1 field). Returns `TaskSchema`, or 404 `TASK_NOT_FOUND`.
- `DELETE /api/tasks/:id` — 204 with no body, or 404 `TASK_NOT_FOUND`.
- Every `/api/files` route needs a signed-in user (401 `UNAUTHENTICATED`). A file belongs to whoever uploaded it: you list, read and delete only your own, and another user's file (or one with no owner) answers 404 `FILE_NOT_FOUND`. In an app with no sign-in, where the router's `authRequired` line is removed, there is no user and every file is open to every visitor.
- `POST /api/files` — multipart form-data, field `file`. 201 `FileMeta`; 413 `FILE_TOO_LARGE` over `MAX_UPLOAD_BYTES`; 413 `STORAGE_FULL` when all files together would pass `MAX_TOTAL_UPLOAD_BYTES` (default 500 MB).
- `GET /api/files` — `{ items, total, nextCursor }` (`limit`, `cursor`), your files only.
- `GET /api/files/:id/meta` — `FileMeta`, or 404.
- `GET /api/files/:id` — the raw bytes. Images/PDF/text preview inline; HTML, SVG, XML and script types download as an attachment under a sandbox CSP.
- `DELETE /api/files/:id` — 204, removes the row and the blob, or 404.

## Data Models

<!-- Name -> shape. Reference the zod schema in shared/src/schemas.ts as the
     source of truth; do not restate field types here — link to the schema. -->

- `User` — see `shared/src/schemas.ts#UserSchema`.
- `Task` — see `shared/src/schemas/task.ts#TaskSchema`. The reference resource;
  `status` is one of `todo | in_progress | done`; `ownerId` is the creating
  user's id or `null` (visible to everyone). Deleting a user deletes their tasks.

## Mocked vs Live

<!-- Which endpoints return canned data (client-only demo state) vs. real DB
     reads. Update as endpoints move from mocked -> live. -->

- All endpoints are live from day one — no client-side mocks.

## Integration Contract Notes

<!-- Non-obvious behaviour: auth semantics, pagination shape, error shape,
     rate limits, side effects. Anything an integrator would file a bug about
     if it were undocumented. -->

- Errors follow `{ error: { message, code, details? } }`. `code` is a stable
  machine-readable string; `message` is human-readable.
- `code: 'VALIDATION'` is returned by the `validate()` middleware; `details`
  contains the zod `flatten()` payload.
- Per-resource 404s use a resource-specific code (`TASK_NOT_FOUND`), not the
  generic `NOT_FOUND` that unmatched `/api/*` routes return. Clients branch on
  `code`, never on `message`.
- List endpoints return an envelope (`{ items, total }`) rather than a bare
  array, so pagination metadata can be added without a breaking change.
- Ownership: every repository function takes the caller's scope first
  (`ownerScope(req)` from `server/src/middleware/scope.ts`), so a route cannot
  forget it. Rows outside the scope read as 404, and updates/deletes on them
  are no-ops that also 404.
- `429 RATE_LIMITED` responses carry the IETF `RateLimit` / `RateLimit-Policy`
  headers (draft-8). Client IPs come from `X-Forwarded-For` only through
  loopback/private proxies (`trust proxy`), so a forged header cannot reset a
  bucket.
- `409 SLOT_TAKEN` is what any route returns when Postgres rejects an
  overlapping booking (exclusion violation `23P01`); the error middleware maps
  it, so a double booking is never a 500. See `server/src/services/booking`.
- With `SKIP_DB=1` (dev only) every resource is served from an in-memory store.
  Reads and writes behave normally; nothing survives a restart.
