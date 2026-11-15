/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { User } from ':mat/common';
import {
  type AuthzContext,
  type AuthzDeps,
  effectivePermissionsInMigration,
  principalFromCaller,
} from '../authz/decide.js';
import { matches } from '../authz/match.js';

/**
 * Whether a caller may reach a migration, and the errors that follow from it.
 *
 * The rule used to be "the owner, or an admin, or nobody owns it". It is now the
 * permission model (R3, R4, R10): a migration is reachable when the caller's
 * effective permissions inside it grant `migration:details.view` — which the owner
 * and Migration Admin always have — or when they hold the operator-level
 * `platform:migration.viewAll`.
 *
 * Two behavioural changes fall out of that, both deliberate:
 *
 * - **An unowned migration is no longer reachable by everyone** (defect D3).
 *   Legacy migrations recorded before `createdBy` existed have no owner, and per
 *   decision O4 they stay ownerless: only `platform:migration.viewAll` holders see
 *   them. Nothing is rewritten on disk to invent an owner.
 * - **A deployed request with no authenticated user grants nothing** (defect D1),
 *   where it previously meant "local deployment, allow everything". Local mode is
 *   decided by the environment in `principalFromCaller`, never by an absent user.
 *
 * These stay synchronous, and are called from 26 sites: the caller always has the
 * migration in hand, so the owner needs no lookup, and the permission reads are
 * synchronous SQLite.
 */

/** The permission that makes a migration visible to its members. */
const VIEW = 'migration:details.view';

/** The operator-level permission that makes every migration visible. */
const VIEW_ALL = 'platform:migration.viewAll';

export function canAccessMigration(
  migration: { id?: string; createdBy?: string },
  user?: User,
  overrides?: Partial<AuthzDeps>,
  ctx?: AuthzContext,
): boolean {
  const granted = effectivePermissionsInMigration(
    principalFromCaller(user, ctx),
    { id: migration.id ?? '', createdBy: migration.createdBy },
    overrides,
  );
  return matches(granted, VIEW) || matches(granted, VIEW_ALL);
}

/**
 * Whether the caller sees every migration regardless of membership — the operator
 * fast path, which lets a list procedure skip reading the migration directory at
 * all. Global permissions do not depend on which migration is asked about, so this
 * is answerable without one.
 */
export function canViewAllMigrations(
  user?: User,
  overrides?: Partial<AuthzDeps>,
  ctx?: AuthzContext,
): boolean {
  const granted = effectivePermissionsInMigration(
    principalFromCaller(user, ctx),
    { id: '' },
    overrides,
  );
  return matches(granted, VIEW_ALL);
}

export function assertMigrationAccess(
  migration: { id: string; createdBy?: string },
  user?: User,
  overrides?: Partial<AuthzDeps>,
  ctx?: AuthzContext,
): void {
  if (canAccessMigration(migration, user, overrides, ctx)) return;

  // Deliberately NOT_FOUND rather than FORBIDDEN: echoing back that a real
  // migration exists is itself a leak to someone who may not see it.
  throw new TRPCError({
    code: 'NOT_FOUND',
    message: `Migration ${migration.id} not found`,
  });
}

/**
 * Which migrations a caller may reach, as `'all'` when they may reach every one.
 *
 * `'all'` is returned for operator-level callers so list procedures can skip the
 * per-row work entirely.
 */
export function accessibleMigrationIds(
  migrations: ReadonlyArray<{ id: string; createdBy?: string }>,
  user?: User,
  overrides?: Partial<AuthzDeps>,
): Set<string> | 'all' {
  if (canViewAllMigrations(user, overrides)) return 'all';

  return new Set(
    migrations
      .filter((migration) => canAccessMigration(migration, user, overrides))
      .map((migration) => migration.id),
  );
}

/**
 * Whether a migration id is reachable, given the result of
 * {@link accessibleMigrationIds}. An id with no migration behind it counts as
 * reachable — it cannot be attributed to an owner, and the procedures downstream
 * already handle a missing migration on their own terms.
 */
export function isAccessibleId(
  migrationId: string | undefined,
  accessible: Set<string> | 'all',
  knownIds?: ReadonlySet<string>,
): boolean {
  if (accessible === 'all') return true;
  if (!migrationId) return true;
  if (knownIds && !knownIds.has(migrationId)) return true;
  return accessible.has(migrationId);
}
