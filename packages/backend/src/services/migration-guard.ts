/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  assertMigrationAccess,
  canAccessMigration,
} from './migration-access.js';
import type { AuthzContext } from '../authz/decide.js';
import { migrationVisibility } from '../authz/visibility.js';

import type { Migration } from '../schema/migrations.js';
import { MigrationStore } from './migration-store.js';
import { TRPCError } from '@trpc/server';
import type { User } from '../middleware/jwt.js';

/**
 * Applies the migration access rule to stored migrations.
 *
 * The rule itself lives in `migration-access.ts` and stays pure; this is the
 * layer that reads the store, so the procedures in `migrations`, `tasks` and
 * `notes` can all guard themselves the same way instead of each growing their
 * own copy.
 */
const migrationStore = new MigrationStore();

/**
 * Load a migration the caller is allowed to reach.
 *
 * Raises the same NOT_FOUND for "does not exist" and "belongs to someone else",
 * so a non-owner cannot use the error to discover that an id is real.
 */
export async function requireAccessibleMigration(
  migrationId: string,
  authenticatedUser?: User,
  ctx?: AuthzContext,
): Promise<Migration> {
  const migration = await migrationStore.get(migrationId);
  if (!migration) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Migration ${migrationId} not found`,
    });
  }

  assertMigrationAccess(migration, authenticatedUser, undefined, ctx);

  return migration;
}

/**
 * Deny the caller a migration they may not reach, but say nothing about one that
 * does not exist.
 *
 * For callers keyed by something other than a migration — a note, a task token —
 * where the procedure has its own handling for a missing migration and this guard
 * should not pre-empt it.
 */
export async function assertMigrationAccessIfKnown(
  migrationId?: string,
  authenticatedUser?: User,
  ctx?: AuthzContext,
): Promise<void> {
  if (!migrationId) return;

  const migration = await migrationStore.get(migrationId);
  if (!migration) return;

  assertMigrationAccess(migration, authenticatedUser, undefined, ctx);
}

/**
 * Whether the caller may reach this migration id, without deciding what error to
 * raise if not.
 *
 * For procedures addressed by something other than a migration id — a task
 * token — so they can report *their* resource as missing rather than echoing back
 * a migration id the caller is not allowed to know about.
 */
export async function canReachMigrationId(
  migrationId?: string,
  authenticatedUser?: User,
  ctx?: AuthzContext,
): Promise<boolean> {
  if (!migrationId) return true;

  const migration = await migrationStore.get(migrationId);
  if (!migration) return true;

  return canAccessMigration(migration, authenticatedUser, undefined, ctx);
}

/**
 * Whether a migration id names one that exists, without deciding whether the
 * caller may reach it.
 *
 * For the authz scope resolver (`authz/scope.ts`): an id no migration owns cannot
 * be attributed to anyone, so there are no permissions to consult and the request
 * belongs to the procedure's own not-found rather than to a denial. Deliberately
 * says nothing about access — that is the decision the resolver's caller makes.
 * Reuses this module's store, so it is the same lookup the guards above do.
 */
export async function migrationExists(migrationId: string): Promise<boolean> {
  return (await migrationStore.get(migrationId)) !== null;
}

/**
 * Guard a procedure keyed by an execution instance rather than a migration. The
 * owning migration is resolved from the instance (matching both the assessment
 * execution and any wave execution); an instance owned by no migration cannot be
 * attributed to anyone, so it stays reachable.
 */
export async function assertExecutionAccess(
  instanceId: string,
  authenticatedUser?: User,
  ctx?: AuthzContext,
): Promise<void> {
  const migration = await migrationStore.findByAssessmentExecution(instanceId);
  if (!migration) return;

  assertMigrationAccess(migration, authenticatedUser, undefined, ctx);
}

/**
 * Every execution instance id a migration owns, mapped to that migration.
 *
 * Built from a single store read, replacing a `findByAssessmentExecution` per row
 * — that scans the whole migrations directory each call. Covers the same two
 * places an instance id can appear: the assessment execution and each wave's.
 */
export async function migrationsByExecutionId(): Promise<
  Map<string, Migration>
> {
  const { migrations } = await migrationStore.list();
  const byExecution = new Map<string, Migration>();

  for (const migration of migrations) {
    if (migration.assessmentExecutionId) {
      byExecution.set(migration.assessmentExecutionId, migration);
    }
    for (const wave of migration.wavePlan?.waves ?? []) {
      if (wave.executionId) byExecution.set(wave.executionId, migration);
    }
  }

  return byExecution;
}

/**
 * Which migration ids this caller may reach, for filtering rows that reference a
 * migration by id (tasks, notes).
 *
 * `accessible` is `'all'` for unrestricted callers. `knownIds` is every migration
 * that exists, so a row pointing at a migration that has since been deleted can
 * be told apart from one pointing at somebody else's.
 */
export async function accessibleMigrationScope(
  authenticatedUser?: User,
  ctx?: object,
): Promise<{ accessible: Set<string> | 'all'; knownIds: Set<string> }> {
  // Delegates to the visibility layer (R10, §7.1), which resolves membership with
  // one indexed query instead of deriving it from a full directory scan, and
  // memoises the answer per request so several guards in one request share it
  // (defect D6). `ctx` is that memo key; without one the answer is computed fresh.
  const { visible, knownIds } = await migrationVisibility(
    authenticatedUser,
    ctx,
  );
  return { accessible: visible, knownIds };
}

export { canAccessMigration };
