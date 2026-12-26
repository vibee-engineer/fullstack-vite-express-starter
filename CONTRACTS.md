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
- `POST /api/auth/register` — body `{ email, password, name? }`. 201 `{ user }` + session cookie; 409 if the email exists; 429 `RATE_LIMITED` after `AUTH_RATE_LIMIT` (default 10) failed attempts per IP in 15 min. The first account that can sign in is `owner`; every later sign-up is `staff` (the password-less seed profile does not count).
- `POST /api/auth/login` — body `{ email, password }`. 200 `{ user }` + session cookie, or 401; 429 `RATE_LIMITED` as for register (successful logins never count).
- `POST /api/auth/logout` — 204, always clears the cookie.
- `GET /api/auth/me` — 200 `{ user }` or 401. The client's "am I signed in?" probe.
- `POST /api/auth/forgot-password` — body `{ email }`. ALWAYS 202 `{ ok: true }`, whether or not the address has an account, so it cannot be used to find out who does. Emails a single-use link (60 minutes) to `APP_URL` (never a request header) with the token in the `#fragment`. Limits: `EMAIL_RATE_LIMIT` (default 10) requests per IP in 15 min counting every request (429), plus one email per address per 60 s and 5 per hour (over the limit: same 202, nothing sent). Needs a sending provider (`EMAIL_DRIVER=resend`); on the log driver the link is printed in the server log outside production only.
- `POST /api/auth/reset-password` — body `{ token, password }` (same password rule as register). 200 `{ user }` + a new session cookie, or 410 `RESET_LINK_INVALID` (unknown, used or expired), 400 on a bad body; failures count toward `AUTH_RATE_LIMIT`. Signs the account out everywhere else, kills its other reset links, and mails the address "your password was changed" (no link).
- `POST /api/auth/verify-email` — body `{ token }` (from the emailed link's `#fragment`). 200 `{ ok: true }` or 410 `VERIFY_LINK_INVALID`. The page the link opens is the client's `/verify-email` (a button posts the token; nothing is spent on load). **Dormant:** only used when `AUTH_REQUIRE_VERIFIED_EMAIL=1`. With it on, register emails the link and answers 201 `{ user, verificationRequired: true }` with NO session cookie, and login answers 403 `EMAIL_NOT_VERIFIED` for a right password on an unconfirmed address. Off (the default): register sends no email and login is never gated. A completed password reset also confirms the address.
- `POST /api/auth/resend-verification` — body `{ email }`. ALWAYS 202; same limits as forgot-password; sends only to an existing, unconfirmed address.
- `GET /api/tasks` — list the caller's tasks plus shared (`ownerId: null`) ones. Query = `TaskListQuerySchema` (`status?`, `q?` case-insensitive search over title + description, `sort` = `createdAt | title` default `createdAt`, `dir` = `asc | desc` default `desc`, `limit` default 50, max 100, `cursor?`). Returns `TaskListSchema` = `{ items, total, nextCursor }`; pass `nextCursor` back as `?cursor=` for the next page (`null` on the last page).
- `GET /api/tasks/:id` — one task, or 404 `TASK_NOT_FOUND` (also for another user's task: never 403, so ids cannot be probed).
- `POST /api/tasks` — create. Body = `CreateTaskSchema`. Returns 201 + `TaskSchema`; `ownerId` is the signed-in user, or `null` when anonymous.
- `PATCH /api/tasks/:id` — partial update. Body = `UpdateTaskSchema` (≥1 field). Returns `TaskSchema`, or 404 `TASK_NOT_FOUND`.
- `DELETE /api/tasks/:id` — 204 with no body, or 404 `TASK_NOT_FOUND`.
- **Sign-in setting** (`shared/src/config/access.ts`, read by client and server). Before choosing a value of `AUTH_MODE` or `FILE_DOWNLOADS`, check that the app has a real sign-in: a screen where a person can sign in, and an account they can sign in with. Change the setting; never remove a guard from a route.

  | `AUTH_MODE`                    | register, login, forgot-password, reset-password | `/api/files` list, upload, details, delete | download                                                   |
  | ------------------------------ | ------------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------- |
  | `'none'`                       | 403 `SIGN_IN_OFF`                                | open, this browser's files                 | open, anyone with the link                                 |
  | `'demo'`, `'server'` (default) | work                                             | signed in, else 401                        | signed in, else 401; open with `FILE_DOWNLOADS = 'anyone'` |

- **`SIGN_IN_OFF`** (403, "Sign-in is not turned on for this app.") is answered before anything is written, mailed or checked. In `'none'` no session is anybody, so `GET /api/auth/me` is 401, also for a session made earlier.
- Every `/api/files` route in an app with sign-in needs a signed-in user (401 `UNAUTHENTICATED`; the download is the one exception, with `FILE_DOWNLOADS = 'anyone'`). A file belongs to whoever uploaded it: you list, read and delete only your own, and another user's file (or one with no owner) answers 404 `FILE_NOT_FOUND`. In `'none'` there is no user: each browser lists, reads and deletes only the files it uploaded (the server keeps a random key in an httpOnly, `Secure` `__Host-` cookie), and anyone who has a file's link can open it; another browser's or a signed-in person's file answers 404 on `/meta` and delete. A browser that clears or blocks cookies lists nothing. So does one that refuses a `Secure` cookie: Safari (WebKit) on any plain-http address, and every browser on a plain-http address other than localhost; files still open by their address. A browser reads its first 50 keys: if more than 50 first uploads are sent together, the files of the rest drop out of its list (they still open by address and use storage), so a client finishes its first upload before it sends many. Keep `large_client_header_buffers` in nginx.conf: with nginx's default, 128 or more first uploads sent together make every page answer 400 until that visitor clears cookies. So a gallery or any shared list keeps its own record per picture and does not use `GET /api/files`. Server code that removes a record's file passes `appFiles` (middleware/scope.ts) to the repository. When an app later gets sign-in, files with no owner or a `visitor:` owner can be given to an account. A file route without the `filesAccess` guard answers 500 `FILES_GUARD_MISSING`.
- `FILE_DOWNLOADS` is `'signed-in'` (default) or `'anyone'`. `'anyone'` lets whoever has a file's link download it; choose it only when the owner of the app asked for public files.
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
