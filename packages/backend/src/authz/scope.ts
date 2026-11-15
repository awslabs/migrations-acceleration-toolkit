/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TaskStore } from ':mat/orchestrator';
import { z } from 'zod';
import type { MigrationLocator, TaskLocator } from './policy.js';
import {
  migrationExists,
  migrationsByExecutionId,
} from '../services/migration-guard.js';

/**
 * Turning a request into the migration it targets (design §5).
 *
 * The policy table says *how* to find the migration for each procedure; this is
 * where those locators are resolved. It runs before the procedure's own zod
 * parser — a `.concat()`ed plugin's middleware is prepended — so the raw input is
 * validated here with a narrow schema per locator rather than trusted.
 *
 * Three outcomes, and the difference matters:
 *
 * - `{ kind: 'resolved' }` — the migration is known; the caller's permissions in
 *   it decide the request.
 * - `{ kind: 'unattributable' }` — the id in the request belongs to no migration
 *   (an execution whose migration was deleted, a task token that does not exist).
 *   The plugin lets these through: there is no migration whose permissions could
 *   be consulted, nothing can be leaked by proceeding, and the procedure reports
 *   its own resource as missing — which is what the existing guards do, and what
 *   avoids echoing back a migration id the caller may not know about.
 * - `{ kind: 'malformed' }` — the input does not carry what the locator needs, so
 *   the check cannot be made and the request is refused rather than waved through.
 */
export type ScopeResolution =
  | { readonly kind: 'resolved'; readonly migrationId: string }
  | { readonly kind: 'unattributable' }
  | { readonly kind: 'malformed'; readonly detail: string };

/** What a work item turns out to be: which engine task, in which migration. */
export interface ResolvedTask {
  /** The `<engine>:<task>` permission the work needs (R5). */
  readonly taskName: string;
  /** The migration the work belongs to, if it has one. */
  readonly migrationId?: string;
}

/** The lookups the locators need, injectable so the resolution is testable. */
export interface ScopeResolvers {
  /** Whether a migration id names one that exists. */
  migrationExists(migrationId: string): Promise<boolean>;
  /** The migration that owns an execution instance, if any. */
  migrationIdForExecution(instanceId: string): Promise<string | undefined>;
  /** The migration a task token belongs to, if any. */
  migrationIdForTaskToken(token: string): Promise<string | undefined>;
  /** The engine task a work item is, found by execution instance and item id. */
  taskForItem(
    instanceId: string,
    itemId: string,
  ): Promise<ResolvedTask | undefined>;
}

let defaults: ScopeResolvers | undefined;

function resolvers(overrides?: Partial<ScopeResolvers>): ScopeResolvers {
  defaults ??= {
    // The same store read the procedures' own guards do, through the seam this
    // module already uses, rather than a second MigrationStore instance.
    migrationExists,
    migrationIdForExecution: async (instanceId) => {
      const byExecution = await migrationsByExecutionId();
      return byExecution.get(instanceId)?.id;
    },
    migrationIdForTaskToken: async (token) => {
      // The task store directly, rather than through the orchestrator: this
      // resolution needs one filesystem read, not a workflow engine.
      const metadata = await taskStore().get(token);
      return metadata?.migrationId;
    },
    taskForItem: async (instanceId, itemId) => {
      // A work item is identified by (instanceId, itemId) in the request, and the
      // task store already indexes both — so this needs the task store rather
      // than loading the execution instance out of the workflow engine.
      const tasks = await taskStore().list({ instanceId });
      const task = tasks.find((candidate) => candidate.itemId === itemId);
      if (!task) return undefined;
      return {
        // Already the fully-qualified `<engine>:<task>` the permission uses, so
        // there is nothing to reassemble and nothing that can disagree.
        taskName: task.taskDefinitionName,
        migrationId: task.migrationId,
      };
    },
  };
  return overrides ? { ...defaults, ...overrides } : defaults;
}

let store: TaskStore | undefined;
const taskStore = (): TaskStore => (store ??= new TaskStore());

// Only the one field each locator needs; everything else in the input is the
// procedure's business, not ours.
const StringField = z.string().min(1);

export async function resolveMigrationScope(
  locator: MigrationLocator,
  rawInput: unknown,
  overrides?: Partial<ScopeResolvers>,
): Promise<ScopeResolution> {
  switch (locator.from) {
    case 'input': {
      const value = field(rawInput, locator.field);
      if (!value.ok) return malformed(locator.field, 'a migration id');
      // The id comes straight from the request, so unlike the locators below it
      // has not been proven to name anything. Entries whose procedure rejects an
      // unknown migration itself opt into saying so, rather than denying it as a
      // permission problem the caller cannot act on (see `MigrationLocator`).
      if (
        locator.unknownId === 'unattributable' &&
        !(await resolvers(overrides).migrationExists(value.value))
      ) {
        return { kind: 'unattributable' };
      }
      return { kind: 'resolved', migrationId: value.value };
    }

    case 'executionId': {
      const value = field(rawInput, locator.field);
      if (!value.ok)
        return malformed(locator.field, 'an execution instance id');
      const migrationId = await resolvers(overrides).migrationIdForExecution(
        value.value,
      );
      return migrationId
        ? { kind: 'resolved', migrationId }
        : { kind: 'unattributable' };
    }

    case 'taskToken': {
      const value = field(rawInput, locator.field);
      if (!value.ok) return malformed(locator.field, 'a task token');
      const migrationId = await resolvers(overrides).migrationIdForTaskToken(
        value.value,
      );
      return migrationId
        ? { kind: 'resolved', migrationId }
        : { kind: 'unattributable' };
    }

    case 'instanceItem': {
      // The migration of a work item, for the entries that need only the scope.
      const task = await resolveTaskScope(locator, rawInput, overrides);
      if (task.kind !== 'resolved') return task;
      return task.migrationId
        ? { kind: 'resolved', migrationId: task.migrationId }
        : { kind: 'unattributable' };
    }
  }
}

/** As {@link ScopeResolution}, for an engine task rather than a migration. */
export type TaskScopeResolution =
  | ({ readonly kind: 'resolved' } & ResolvedTask)
  | { readonly kind: 'unattributable' }
  | { readonly kind: 'malformed'; readonly detail: string };

/**
 * Which engine task a request is asking to work on (R5), and in which migration.
 *
 * The task's fully-qualified `<engine>:<task>` name *is* the permission, and the
 * task store already holds it — so the two cannot disagree about what a task is
 * called. The migration comes from the same record, because an engine-task
 * permission is granted by a migration role and has to be evaluated in that
 * migration's scope.
 */
export async function resolveTaskScope(
  locator: TaskLocator,
  rawInput: unknown,
  overrides?: Partial<ScopeResolvers>,
): Promise<TaskScopeResolution> {
  switch (locator.from) {
    case 'instanceItem': {
      const instanceId = field(rawInput, 'instanceId');
      const itemId = field(rawInput, 'itemId');
      if (!instanceId.ok)
        return malformed('instanceId', 'an execution instance id');
      if (!itemId.ok) return malformed('itemId', 'a work item id');

      const task = await resolvers(overrides).taskForItem(
        instanceId.value,
        itemId.value,
      );
      // No task behind the item — nothing to check, and the procedure reports the
      // item as missing on its own terms.
      return task ? { kind: 'resolved', ...task } : { kind: 'unattributable' };
    }

    case 'taskName': {
      const value = field(rawInput, locator.field);
      if (!value.ok) {
        return malformed(
          locator.field,
          'a fully-qualified <engine>:<task> name',
        );
      }
      // A definition read names the task but no migration: the caller is asking
      // about the catalogue, not about work inside a migration.
      return { kind: 'resolved', taskName: value.value };
    }
  }
}

/** Test seam: forget the lazily-built default resolvers. */
export function resetScopeResolvers(): void {
  defaults = undefined;
}

function field(
  rawInput: unknown,
  name: string,
): { ok: true; value: string } | { ok: false } {
  if (typeof rawInput !== 'object' || rawInput === null) return { ok: false };
  const parsed = StringField.safeParse(
    (rawInput as Record<string, unknown>)[name],
  );
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
}

// Typed as the bare variant rather than as one of the unions, so both the
// migration and the task resolution can return it.
function malformed(
  name: string,
  expected: string,
): { readonly kind: 'malformed'; readonly detail: string } {
  return { kind: 'malformed', detail: `input.${name} is not ${expected}` };
}
