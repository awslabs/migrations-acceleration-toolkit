/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { User } from ':mat/common';
import type { Migration } from '../schema/migrations.js';
import { MigrationStore } from '../services/migration-store.js';
import { getPermissionStore } from '../services/permissions/permission-store.js';
import {
  type AuthzContext,
  type AuthzDeps,
  effectivePermissionsInMigration,
  principalFromCaller,
} from './decide.js';
import { MIGRATION_DETAILS_VIEW, VIEW_ALL_MIGRATIONS } from './catalogue.js';
import { matches } from './match.js';

/**
 * What a caller may *see* (R10).
 *
 * Denying a read outright is the wrong answer for a list: the caller is allowed to
 * ask, they are just not allowed to see every row. So this returns a scope the read
 * paths narrow their results with — and, for the registry, push into SQL — rather
 * than an error.
 *
 * `'all'` is the operator answer (`platform:migration.viewAll`, `platform:*`, or
 * local mode) and lets a caller skip the per-row work entirely.
 *
 * Two things make this cheap enough to run on every read (defect D6):
 *
 * - the membership half is a **single indexed query** on `user_roles`
 *   (`migrationIdsWithPermission`), not a scan of every migration's JSON;
 * - the whole answer is **memoised per request**, so several guards in one request
 *   share one computation — including the migration read below.
 *
 * The ownership half does need the migration records, because R3 says the owner
 * always has full permission *even if their role assignment was deleted*, and
 * ownership lives in `Migration.createdBy`. Execution ownership is derived from the
 * same records rather than read again.
 */

/** Migration ids a caller may see, or `'all'` for an unrestricted caller. */
export type VisibleScope = 'all' | Set<string>;

export interface MigrationVisibility {
  readonly visible: VisibleScope;
  /**
   * Every migration id that exists. Lets a caller tell a row pointing at a deleted
   * migration (not attributable to anyone, so left visible) apart from one pointing
   * at somebody else's.
   */
  readonly knownIds: Set<string>;
  /** Execution instance id → the migration that owns it, from the same read. */
  readonly executionOwners: Map<string, string>;
}

export interface VisibilityDeps extends Partial<AuthzDeps> {
  /** Every migration, for the ownership half. Injectable for tests. */
  readonly listMigrations?: () => Promise<Migration[]>;
}

// Keyed on the request context object, so entries die with the request.
const perRequest = new WeakMap<object, Promise<MigrationVisibility>>();

/**
 * Which migrations this caller may see, computed once per request.
 *
 * `ctx` is the memo key: pass the tRPC context and repeated calls within one
 * request share the work. Omit it and the answer is computed fresh.
 */
export function migrationVisibility(
  user?: User,
  ctx?: object,
  deps?: VisibilityDeps,
): Promise<MigrationVisibility> {
  if (!ctx) return computeVisibility(user, undefined, deps);

  let pending = perRequest.get(ctx);
  if (!pending) {
    pending = computeVisibility(user, ctx, deps);
    perRequest.set(ctx, pending);
  }
  return pending;
}

async function computeVisibility(
  user?: User,
  ctx?: object,
  deps?: VisibilityDeps,
): Promise<MigrationVisibility> {
  const principal = principalFromCaller(user, ctx as AuthzContext | undefined);
  const store = deps?.store ?? getPermissionStore();

  // Global permissions do not depend on which migration is asked about, so the
  // operator fast path is answerable without reading anything.
  const globalGrant = effectivePermissionsInMigration(
    principal,
    { id: '' },
    deps,
  );
  if (matches(globalGrant, VIEW_ALL_MIGRATIONS)) {
    return { visible: 'all', knownIds: new Set(), executionOwners: new Map() };
  }

  const visible = new Set<string>();
  if (principal.mode === 'user' && principal.userId) {
    // The membership half: one indexed query, with wildcard grants applied by the
    // matcher rather than restated in SQL.
    for (const migrationId of store.migrationIdsWithPermission({
      userId: principal.userId,
      permission: MIGRATION_DETAILS_VIEW,
    })) {
      visible.add(migrationId);
    }
  }

  const migrations = await (deps?.listMigrations ?? defaultListMigrations)();
  const knownIds = new Set<string>();
  const executionOwners = new Map<string, string>();

  for (const migration of migrations) {
    knownIds.add(migration.id);

    // Both places an execution id can appear: the assessment run and each wave's.
    if (migration.assessmentExecutionId) {
      executionOwners.set(migration.assessmentExecutionId, migration.id);
    }
    for (const wave of migration.wavePlan?.waves ?? []) {
      if (wave.executionId) executionOwners.set(wave.executionId, migration.id);
    }

    if (visible.has(migration.id)) continue;

    // R3: ownership is not revocable by deleting a role assignment, so it is
    // checked from the record rather than inferred from `user_roles`. Service
    // principals are resolved the same way, through their fixed permission set.
    const granted = effectivePermissionsInMigration(principal, migration, deps);
    if (matches(granted, MIGRATION_DETAILS_VIEW)) visible.add(migration.id);
  }

  return { visible, knownIds, executionOwners };
}

/**
 * Whether a migration id is visible, given a {@link MigrationVisibility}. An id
 * with no migration behind it counts as visible: it cannot be attributed to an
 * owner, and the procedures downstream handle a missing migration themselves.
 */
export function isVisible(
  migrationId: string | undefined,
  { visible, knownIds }: MigrationVisibility,
): boolean {
  if (visible === 'all') return true;
  if (!migrationId) return true;
  if (!knownIds.has(migrationId)) return true;
  return visible.has(migrationId);
}

/**
 * The execution instances a caller may see, for registry rows keyed by execution
 * rather than by migration (§7.2).
 *
 * `'all'` skips the filter. An **empty set** means "nothing", which the read paths
 * must honour as *no rows* rather than as *no filter* — the difference between
 * showing a user nothing and showing them everything.
 */
export async function visibleExecutionIds(
  user?: User,
  ctx?: object,
  deps?: VisibilityDeps,
): Promise<VisibleScope> {
  const visibility = await migrationVisibility(user, ctx, deps);
  if (visibility.visible === 'all') return 'all';

  const executionIds = new Set<string>();
  for (const [executionId, migrationId] of visibility.executionOwners) {
    if (visibility.visible.has(migrationId)) executionIds.add(executionId);
  }
  return executionIds;
}

/** Test seam: forget a request's memoised answer. */
export function resetVisibilityMemo(ctx: object): void {
  perRequest.delete(ctx);
}

async function defaultListMigrations(): Promise<Migration[]> {
  const { migrations } = await new MigrationStore().list();
  return migrations;
}
