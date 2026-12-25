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
 * `private` (the second argument) is that rule for rows that belong to one
 * person, such as uploaded files:
 *
 *   signed in as user U → U's rows only; an ownerless row does not exist for U
 *   no user, no sign-in → ownerless rows only, and new rows have no owner
 *   no user, sign-in on → 401: a route reached the data without its guard
 *
 * `download` is `private`, except that an app with public downloads
 * (FILE_DOWNLOADS in shared/src/config/access.ts) finds any row by its id.
 */

import type { Request } from 'express';

import { downloadsArePublic, signInOn } from '../env';

/** The 401 answer for a request that needs a signed-in user and has none. */
export class UnauthenticatedError extends Error {
  readonly status = 401;
  readonly code = 'UNAUTHENTICATED';
  constructor() {
    super('Authentication required.');
    this.name = 'UnauthenticatedError';
  }
}

export interface OwnerScope {
  /** `null` = signed out. */
  ownerId: string | null;
}

/** The scope of the current request. Needs `attachUser` (or `authRequired`) upstream. */
export function ownerScope(req: Request): OwnerScope {
  return { ownerId: req.user?.id ?? null };
}

/** Whose `private` rows `scope` works on: the user's, or the ownerless ones in an app with no sign-in. */
export function privateOwner(scope: OwnerScope): string | null {
  if (scope.ownerId === null && signInOn()) throw new UnauthenticatedError();
  return scope.ownerId;
}

/** `shared`: ownerless rows are everyone's. `private`: every row is one person's. */
export type Visibility = 'shared' | 'private' | 'download';

/** The `private` and `download` filters have the same shape for Prisma and Mongo. */
export function visibleTo(
  scope: OwnerScope,
  visibility: 'private' | 'download',
): { ownerId?: string | null };
/** Prisma `where` fragment: the rows `scope` may read or write. */
export function visibleTo(
  scope: OwnerScope,
): { OR: { ownerId: string | null }[] } | { ownerId: null };
export function visibleTo(
  scope: OwnerScope,
  visibility: Visibility = 'shared',
): { ownerId?: string | null; OR?: { ownerId: string | null }[] } {
  if (visibility === 'download' && downloadsArePublic()) return {};
  if (visibility !== 'shared') return { ownerId: privateOwner(scope) };
  return scope.ownerId
    ? { OR: [{ ownerId: scope.ownerId }, { ownerId: null }] }
    : { ownerId: null };
}

/** The `shared` rule for in-memory rows. */
export function canSee(scope: OwnerScope, row: { ownerId: string | null }): boolean {
  return row.ownerId === null || row.ownerId === scope.ownerId;
}
