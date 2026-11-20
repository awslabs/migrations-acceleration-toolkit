/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { StoredTaskDefinition } from ':mat/orchestrator';
import type { User } from ':mat/common';
import type { PermissionChoice } from '../schema/permission-api.js';
import { allEngineTasksPermission } from './grammar.js';
import { getPermissionStore } from '../services/permissions/permission-store.js';
import { MigrationStore } from '../services/migration-store.js';
import {
  type AuthzDeps,
  effectivePermissionsInMigration,
  principalFromUser,
} from './decide.js';
import { matches } from './match.js';

/**
 * Engine-task permissions (R5) — the half of the model that is **discovered, not
 * catalogued**.
 *
 * An engine's tasks are whatever that engine says they are, so there is nothing to
 * declare in code: the task store already holds every discovered task under its
 * fully-qualified `<engine>:<task>` name, which *is* the permission string. Reading
 * from there means the role editor offers real task names, and the name it offers
 * cannot disagree with the name enforcement checks.
 */

export interface EngineTaskDeps {
  /** Every discovered task definition. */
  readonly listTaskDefinitions: () => Promise<StoredTaskDefinition[]>;
}

/**
 * The engine-task permissions a role editor can offer: one per discovered task,
 * plus an `<engine>:*` for each engine that has any.
 *
 * Ordered engine by engine, wildcard first, so the list reads as "everything this
 * engine does, then each individual task".
 */
export async function engineTaskChoices(
  deps: EngineTaskDeps,
): Promise<PermissionChoice[]> {
  const definitions = await deps.listTaskDefinitions();

  const byEngine = new Map<string, StoredTaskDefinition[]>();
  for (const definition of definitions) {
    const tasks = byEngine.get(definition.engineName) ?? [];
    tasks.push(definition);
    byEngine.set(definition.engineName, tasks);
  }

  const choices: PermissionChoice[] = [];
  for (const [engineName, tasks] of [...byEngine.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    choices.push({
      key: allEngineTasksPermission(engineName),
      kind: 'engineTask',
      description: `Work on any task the ${engineName} engine exposes`,
      custom: false,
    });
    for (const task of tasks.sort((a, b) => a.name.localeCompare(b.name))) {
      choices.push({
        key: task.name,
        kind: 'engineTask',
        description:
          task.description ||
          `Work on the ${task.taskName} task of the ${engineName} engine`,
        custom: false,
      });
    }
  }
  return choices;
}

/**
 * Whether the caller may work on a task **somewhere** — in any migration they hold
 * a role in.
 *
 * This is the question a task-*catalogue* read asks: `taskDefinitions.list` and
 * `.get` name no migration, so "may they run it here" has no meaning. Someone who
 * may run `mat-database:assessment` in one migration may reasonably know the task
 * exists; someone who may run it nowhere has no business seeing it.
 *
 * One indexed query per task name, with wildcard grants applied by the matcher.
 *
 * Keyed on the user alone, with no groups: a Cognito group confers **system** roles
 * only (`permissionsForUser` restricts the group clause to `scope = 'system'`, and
 * `seed.ts` maps the one group MAT ships to a system role), and a system role cannot
 * hold an engine-task permission at all — `assertPermissionsForScope` rejects it. So
 * there is no group path to an engine task to miss here. Pinned by
 * `permission-store.test.ts`, since the day that stops being true this would start
 * denying legitimate access.
 */
export function canRunTaskSomewhere(
  userId: string,
  taskName: string,
  deps?: Partial<AuthzDeps>,
): boolean {
  const store = deps?.store ?? getPermissionStore();
  return (
    store.migrationIdsWithPermission({ userId, permission: taskName }).size > 0
  );
}

/**
 * Whether a caller may work a specific engine task in a specific migration.
 *
 * The task token is a **bearer capability**: whoever holds it can drive the engine
 * directly (the engine authorizes nothing, by R1), and the engine's callback is
 * authenticated by the token alone. So handing the token to a caller who may not run the
 * task effectively grants them the task — which is how a reviewer came to complete a
 * discovery task they held no permission for.
 *
 * This is the check that makes the token issuance itself a permission decision, so the
 * capability is never handed out in the first place.
 */
export function canRunTaskInMigration(
  user: User | undefined,
  migration: { id?: string; createdBy?: string } | undefined,
  taskDefinitionName: string,
  overrides?: Partial<AuthzDeps>,
): boolean {
  const granted = effectivePermissionsInMigration(
    principalFromUser(user),
    { id: migration?.id ?? '', createdBy: migration?.createdBy },
    overrides,
  );
  return matches(granted, taskDefinitionName);
}

/**
 * Who may work a task that belongs to **no migration**.
 *
 * Such a task has no owner and no roles to consult: `migrationId` comes from the
 * workflow's `$input.migrationId`, so a workflow started outside a migration produces
 * tasks nobody can be attributed to. The read filters call those tasks *visible* to
 * everyone (`isVisible`), and this used to mirror that — but visibility and capability
 * are different questions, as the task list itself says, and this one decides whether
 * the **task token** is handed over. The token is a bearer capability, so mirroring the
 * permissive read rule gave any authenticated caller a token for every unattributed
 * task. Raised in review of !417.
 *
 * The rule is now the one the middleware already uses for a task-*catalogue* read,
 * which faces the same "no migration is named" problem: the caller must be able to run
 * this task *somewhere*. Someone who may run `mat-database:assessment` in a migration
 * of theirs may work an unattributed one; someone who may run it nowhere may not.
 */
export function canRunUnattributedTask(
  user: User | undefined,
  taskDefinitionName: string,
  overrides?: Partial<AuthzDeps>,
): boolean {
  const principal = principalFromUser(user);
  // Local mode bypasses every check by design (R2), here as everywhere else.
  if (principal.mode === 'local') return true;
  // Anonymous, or a user principal with no id: nobody, holding nothing.
  if (principal.mode !== 'user' || !principal.userId) return false;
  return canRunTaskSomewhere(principal.userId, taskDefinitionName, overrides);
}

/** What the check needs to know about a task instance to decide it. */
export interface RunnableTask {
  readonly migrationId?: string;
  readonly taskDefinitionName: string;
}

/**
 * The same decision for a task *instance*, resolving the migration's owner for it.
 *
 * Every place the platform would hand out a task token asks this, so the rule cannot
 * drift between them — the task list, the task subscription, an execution's items and the
 * engine gateway all share it. The owner lookup is injectable because those callers
 * usually have several tasks from one migration and should not read it once per task.
 *
 * A task with no migration cannot be attributed to anyone, so `canRunUnattributedTask`
 * decides it — a permission question rather than the free pass it was.
 */
export async function mayRunTaskInstance(
  task: RunnableTask | undefined,
  user: User | undefined,
  deps?: {
    migrationOwner?: (migrationId: string) => Promise<string | undefined>;
    authz?: Partial<AuthzDeps>;
  },
): Promise<boolean> {
  if (!task) return false;
  if (!task.migrationId) {
    return canRunUnattributedTask(user, task.taskDefinitionName, deps?.authz);
  }

  const owner = deps?.migrationOwner
    ? await deps.migrationOwner(task.migrationId)
    : await migrationOwner(task.migrationId);

  return canRunTaskInMigration(
    user,
    { id: task.migrationId, createdBy: owner },
    task.taskDefinitionName,
    deps?.authz,
  );
}

/**
 * Who created a migration, or undefined if it cannot be read.
 *
 * Ownership is a grant (R3), so failing to read it can only narrow what the caller may
 * do — never widen it.
 */
export async function migrationOwner(
  migrationId: string,
): Promise<string | undefined> {
  return new MigrationStore()
    .get(migrationId)
    .then((migration) => migration?.createdBy)
    .catch(() => undefined);
}

/**
 * A `migrationOwner` that reads each migration once. Use one per request when
 * deciding many tasks: My Tasks lists a thousand tasks from ~140 migrations,
 * and without this every task cost its own read of the migration record.
 */
export function rememberingMigrationOwner(
  lookup: (migrationId: string) => Promise<string | undefined> = migrationOwner,
): (migrationId: string) => Promise<string | undefined> {
  const owners = new Map<string, Promise<string | undefined>>();
  return (migrationId) => {
    const known = owners.get(migrationId);
    if (known) return known;
    const pending = lookup(migrationId);
    owners.set(migrationId, pending);
    return pending;
  };
}

/**
 * Strip the task tokens a caller may not use out of an execution's items.
 *
 * An execution item keeps its task token in `$metadata`, and the task board reads it as a
 * fallback when the polled task list lags behind (`useBoardData`). That makes this the
 * *second* place the platform hands out a token, and it is the one that kept a reviewer's
 * card clickable after `tasks.list` had already learned to withhold it. The capability is
 * the token, so both paths ask `mayRunTaskInstance`.
 *
 * Each migration's owner is read at most once. A token whose task can no longer be
 * resolved is dropped — it authorizes nothing at the gateway either.
 */
export async function redactUnrunnableTaskTokens<
  T extends { items: { taskToken?: string }[] },
>(
  instance: T,
  user: User | undefined,
  deps: {
    task: (token: string) => Promise<RunnableTask | null | undefined>;
    migrationOwner?: (migrationId: string) => Promise<string | undefined>;
    authz?: Partial<AuthzDeps>;
  },
): Promise<T> {
  const tokens = [
    ...new Set(
      instance.items
        .map((item) => item.taskToken)
        .filter((token): token is string => !!token),
    ),
  ];
  if (tokens.length === 0) return instance;

  const ownerOf = rememberingMigrationOwner(deps.migrationOwner);
  const runnable = new Set<string>();
  await Promise.all(
    tokens.map(async (token) => {
      const task = await deps.task(token).catch(() => null);
      if (!task) return;
      const allowed = await mayRunTaskInstance(task, user, {
        migrationOwner: ownerOf,
        authz: deps.authz,
      });
      if (allowed) runnable.add(token);
    }),
  );

  return {
    ...instance,
    items: instance.items.map((item) =>
      item.taskToken && !runnable.has(item.taskToken)
        ? { ...item, taskToken: undefined }
        : item,
    ),
  };
}
