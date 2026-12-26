/**
 * Ownership scoping — the guard against BOLA / IDOR (OWASP API Security #1:
 * "user A changes the id in the URL and reads user B's record").
 *
 * Every repository method takes an `OwnerScope` as its FIRST argument, so an
 * unscoped query does not typecheck. Rules (taskRepository implements them):
 *
 *   signed out          → sees and edits SHARED rows only (`ownerId: null`)
 *   signed in as user U → sees and edits U's rows + SHARED rows; creates as U
 *   anyone else's row   → does not exist for you: GET/PATCH/DELETE → 404
 *                         (404, not 403, so ids cannot be probed)
 *
 * Shared rows keep the seeded demo world visible before anyone signs in. For a
 * resource that must never be shared (invoices, health records), require
 * `authRequired` on its router and drop the `ownerId: null` branch in
 * `visibleTo`.
 *
 * Uploaded files belong to whoever uploaded them: `privateOwners` says whose
 * rows a request lists and deletes, `mayDownload` which row it may open:
 *
 *   signed in as user U → U's rows only; other rows do not exist for U
 *   no user, no sign-in → the rows of this browser (middleware/visitor.ts); it
 *                         opens any visitor's row and ownerless rows by id, and
 *                         never a signed-in person's
 *   no user, sign-in on → 401: a route reached the data without its guard
 *   `appFiles`          → the app's own code: every row
 *
 * An app with public downloads (FILE_DOWNLOADS in shared/src/config/access.ts)
 * opens any row by its id.
 */

import type { Request } from 'express';

import { downloadsArePublic, signInOn } from '../env';
import { VISITOR_PREFIX, type Visitor } from './visitor';

/** The 401 answer for a request that needs a signed-in user and has none. */
export class UnauthenticatedError extends Error {
  readonly status = 401;
  readonly code = 'UNAUTHENTICATED';
  constructor() {
    super('Authentication required.');
    this.name = 'UnauthenticatedError';
  }
}

/** The 500 answer for a file route that forgot its guard. */
export class FilesGuardMissingError extends Error {
  readonly status = 500;
  readonly code = 'FILES_GUARD_MISSING';
  constructor() {
    super('This route has no files guard: add `filesAccess` to it.');
    this.name = 'FilesGuardMissingError';
  }
}

export interface OwnerScope {
  /** `null` = signed out. */
  ownerId: string | null;
  /** This browser's keys; `filesAccess` sets them in an app with no sign-in. */
  visitor?: Visitor;
  /** The app's own code. Only `appFiles` has it. */
  app?: true;
}

/**
 * The scope of the app's own code (a seed, removing a record's file): every
 * file, whoever uploaded it. Never use it to answer a visitor's choice of id
 * in /api/files.
 */
export const appFiles: OwnerScope = Object.freeze({ ownerId: null, app: true });

/** The scope of the current request. Needs `attachUser` (or `authRequired`) upstream. */
export function ownerScope(req: Request): OwnerScope {
  return { ownerId: req.user?.id ?? null, visitor: req.visitor };
}

/** The owners whose files `scope` lists, reads and deletes; `null` = every row. */
export function privateOwners(scope: OwnerScope): string[] | null {
  if (scope.app) return null;
  if (scope.ownerId !== null) return [scope.ownerId];
  if (signInOn()) throw new UnauthenticatedError();
  if (!scope.visitor) throw new FilesGuardMissingError();
  return scope.visitor.ids;
}

/** The owner a new file gets. A browser with no key is given one here. */
export function newOwner(scope: OwnerScope): string | null {
  const owners = privateOwners(scope);
  if (owners === null) return null;
  return owners[0] ?? scope.visitor!.mint();
}

/**
 * May `scope` open `row` by its id? Pass the row even when it was not found, so
 * a request with no guard or no user is refused whatever the id is.
 */
export function mayDownload<Row extends { ownerId: string | null }>(
  scope: OwnerScope,
  row: Row | null,
): row is Row {
  if (scope.app || downloadsArePublic()) return row !== null;
  const owners = privateOwners(scope)!;
  if (row === null) return false;
  // A visitor: every row no signed-in person owns.
  if (scope.ownerId === null) return row.ownerId?.startsWith(VISITOR_PREFIX) ?? true;
  return row.ownerId !== null && owners.includes(row.ownerId);
}

/** Prisma `where` fragment: the `shared` rows `scope` may read or write. */
export function visibleTo(
  scope: OwnerScope,
): { OR: { ownerId: string | null }[] } | { ownerId: null } {
  return scope.ownerId
    ? { OR: [{ ownerId: scope.ownerId }, { ownerId: null }] }
    : { ownerId: null };
}

/** The `shared` rule for in-memory rows. */
export function canSee(scope: OwnerScope, row: { ownerId: string | null }): boolean {
  return row.ownerId === null || row.ownerId === scope.ownerId;
}
