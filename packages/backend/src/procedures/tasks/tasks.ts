/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { type User, zAsyncIterable } from ':mat/common';
import { publicProcedure } from '../../init.js';
import {
  mayRunTaskInstance,
  rememberingMigrationOwner,
} from '../../authz/engine-tasks.js';
import {
  accessibleMigrationScope,
  assertMigrationAccessIfKnown,
  canReachMigrationId,
} from '../../services/migration-guard.js';
import {
  WorkflowOrchestrator,
  TaskStatusSchema,
  type TaskMetadata,
} from ':mat/orchestrator';

/**
 * Zod schema for TaskMetadata in API responses.
 */
const TaskMetadataSchema = z.object({
  /**
   * The task's token — **withheld** from a caller who may not run the task.
   *
   * The token is a bearer capability: the engine authorizes nothing (R1) and its callback
   * is authenticated by the token alone, so handing it over is equivalent to granting the
   * task. A caller who lacks the task's `<engine>:<task>` permission therefore sees that
   * the task exists (they are a member of the migration) but receives no token for it, and
   * so cannot drive the engine.
   */
  token: z.string().optional(),
  name: z.string(),
  /** Engine-supplied i18n key for a localised label (namespace-qualified) */
  labelKey: z.string().optional(),
  type: z.enum(['sync', 'async', 'user']),
  instanceId: z.string(),
  migrationId: z.string().optional(),
  waveId: z.string().optional(),
  migrationName: z.string().optional(),
  itemId: z.string().optional(),
  messageId: z.string().optional(),
  taskDefinitionName: z.string(),
  engineName: z.string(),
  extensionSlot: z.string().optional(),
  status: TaskStatusSchema,
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
});

/**
 * Singleton orchestrator instance — shared with migrations procedures.
 * In a real app this would be injected via context; for now we instantiate
 * a new one which reads from the same filesystem paths.
 */
const orchestrator = new WorkflowOrchestrator();

/**
 * List runtime task instances with optional filtering by status and/or execution instance ID.
 */
export const listTasks = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'tasks_list',
      description:
        'List runtime task instances. Optionally filter by status (started, completed, failed) and/or execution instance ID.',
    },
  })
  .input(
    z.object({
      status: TaskStatusSchema.optional(),
      instanceId: z.string().optional(),
      migrationId: z.string().optional(),
      waveId: z.string().optional(),
    }),
  )
  .output(
    z.object({
      tasks: z.array(TaskMetadataSchema),
      total: z.number().int().nonnegative(),
    }),
  )
  .query(async ({ input, ctx }) => {
    const store = orchestrator.getTaskStore();
    const tasks = await store.list({
      status: input.status,
      instanceId: input.instanceId,
      migrationId: input.migrationId,
      waveId: input.waveId,
    });

    // Unfiltered, this lists every task on the platform — it is what backs My
    // Tasks — so it has to drop the ones belonging to other people's migrations.
    // A task whose migration has since been deleted cannot be attributed to an
    // owner and stays visible.
    const { accessible, knownIds } = await accessibleMigrationScope(
      ctx.authenticatedUser,
      ctx,
    );
    const visible =
      accessible === 'all'
        ? tasks
        : tasks.filter(
            (task) =>
              !knownIds.has(task.migrationId) ||
              accessible.has(task.migrationId),
          );

    // Visibility is not the same as capability: a member may see every task in their
    // migration, but the token only goes to whoever may actually run that task.
    const ownerOf = rememberingMigrationOwner();
    const withTokens = await Promise.all(
      visible.map(async (task) => {
        const mapped = mapTaskToOutput(task);
        return (await mayRunTask(task, ctx, ownerOf))
          ? mapped
          : { ...mapped, token: undefined };
      }),
    );

    return { tasks: withTokens, total: withTokens.length };
  });

/**
 * Whether this caller may work the given task — the check that decides whether they get
 * its token.
 *
 * Shared with the execution-items read and the engine gateway (`mayRunTaskInstance`), so
 * every path that could hand out a token asks the same question.
 */
async function mayRunTask(
  task: TaskMetadata,
  ctx: { authenticatedUser?: User },
  migrationOwner?: (migrationId: string) => Promise<string | undefined>,
): Promise<boolean> {
  return mayRunTaskInstance(task, ctx.authenticatedUser, { migrationOwner });
}

/**
 * Get a specific runtime task instance by its token (UUID).
 */
export const getTask = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'tasks_get',
      description:
        'Get a specific runtime task instance by its token (UUID). Returns full metadata including status, timing, and routing information.',
    },
  })
  .input(
    z.object({
      token: z.string(),
    }),
  )
  .output(
    z.object({
      task: TaskMetadataSchema,
    }),
  )
  .query(async ({ input, ctx }) => {
    const store = orchestrator.getTaskStore();
    const metadata = await store.get(input.token);

    if (!metadata) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task ${input.token} not found`,
      });
    }

    // A task is reachable exactly when its migration is. Reported as the *task*
    // being missing: echoing back a migration id the caller may not see would
    // itself be a leak.
    if (
      !(await canReachMigrationId(
        metadata.migrationId,
        ctx.authenticatedUser,
        ctx,
      ))
    ) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task ${input.token} not found`,
      });
    }

    // Seeing the task is membership; *working* it is the task's own permission. The
    // token is what the engine accepts, so a caller who may not run this task gets the
    // metadata without it — enough to render a card, not enough to drive the engine.
    const mapped = mapTaskToOutput(metadata);
    return {
      task: (await mayRunTask(metadata, ctx))
        ? mapped
        : { ...mapped, token: undefined },
    };
  });

const TASK_SUBSCRIBE_POLL_INTERVAL_MS = 500;

/**
 * Sleep that resolves as soon as the subscription is aborted.
 *
 * Without the signal wiring, a disconnecting client still waited out a full
 * poll interval before the loop could notice it had gone.
 *
 * Exported for tests — it is the mechanism that makes the poll loop responsive
 * to a disconnect, so it is worth locking in directly.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Subscribe to task list changes for a migration.
 * Polls the task store and yields the full task list whenever it changes.
 *
 * The loop is bounded by `signal`: tRPC cancels a generator subscription by
 * queueing `.return()`, which is only processed when the generator reaches a
 * `yield`. Because this generator only yields when the fingerprint *changes*, a
 * migration that is idle or finished never reaches one — so without an explicit
 * aborted check the poll loop kept rescanning the task store forever for a
 * client that had long since disconnected, and those orphaned loops accumulated
 * for the lifetime of the process.
 */
export const subscribeTasks = publicProcedure
  .input(
    z.object({
      migrationId: z
        .string()
        .describe('Migration ID (watches across all executions)'),
    }),
  )
  .output(
    zAsyncIterable({
      yield: z.object({
        tasks: z.array(TaskMetadataSchema),
        total: z.number().int().nonnegative(),
      }),
      tracked: false,
    }),
  )
  .subscription(async function* ({ input, signal, ctx }) {
    await assertMigrationAccessIfKnown(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const store = orchestrator.getTaskStore();
    let lastFingerprint = '';

    while (!signal?.aborted) {
      const tasks = await store.list({ migrationId: input.migrationId });
      // Same rule as the list read: the stream carries the tasks, and a token only for
      // the ones this caller may run.
      const ownerOf = rememberingMigrationOwner();
      const mapped = await Promise.all(
        tasks.map(async (task) => {
          const row = mapTaskToOutput(task);
          return (await mayRunTask(task, ctx, ownerOf))
            ? row
            : { ...row, token: undefined };
        }),
      );
      const output = { tasks: mapped, total: mapped.length };

      // Build a fingerprint from task count + statuses + latest timestamps
      const fingerprint = tasks
        .map((t) => `${t.token}:${t.status}:${t.finishedAt ?? ''}`)
        .join('|');

      if (fingerprint !== lastFingerprint) {
        lastFingerprint = fingerprint;
        yield output;
      }

      await sleep(TASK_SUBSCRIBE_POLL_INTERVAL_MS, signal);
    }
  });

/** Map TaskMetadata to API output format */
function mapTaskToOutput(metadata: TaskMetadata) {
  return {
    token: metadata.token,
    name: metadata.name,
    labelKey: metadata.labelKey,
    type: metadata.type as 'sync' | 'async' | 'user',
    instanceId: metadata.instanceId,
    migrationId: metadata.migrationId,
    waveId: metadata.waveId,
    migrationName: metadata.migrationName,
    itemId: metadata.itemId,
    messageId: metadata.messageId,
    taskDefinitionName: metadata.taskDefinitionName,
    engineName: metadata.engineName,
    extensionSlot: metadata.extensionSlot,
    status: metadata.status,
    startedAt: metadata.startedAt,
    finishedAt: metadata.finishedAt,
    error: metadata.error,
  };
}
