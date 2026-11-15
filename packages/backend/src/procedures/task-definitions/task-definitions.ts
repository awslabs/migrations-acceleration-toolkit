/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { publicProcedure } from '../../init.js';
import type { User } from ':mat/common';
import {
  type AuthzContext,
  globalPermissions,
  principalFromCaller,
} from '../../authz/decide.js';
import { canRunTaskSomewhere } from '../../authz/engine-tasks.js';
import { matches } from '../../authz/match.js';
import { matDataPath } from ':mat/common';
import { TaskManager, type StoredTaskDefinition } from ':mat/orchestrator';

/**
 * Task definition schema for API responses
 */
const TaskDefinitionSchema = z.object({
  name: z.string(),
  type: z.enum(['sync', 'async', 'user']),
  description: z.string(),
  inputSchema: z.any().optional(),
  outputSchema: z.any().optional(),
  extensionSlot: z.string().optional(),
  /** Engine-level Piral extension slot for the migration-level view */
  migrationExtensionSlot: z.string().optional(),
  engineName: z.string().optional(),
  engineUrl: z.string().optional(),
  path: z.string().optional(),
  protocol: z.enum(['rest-json', 'trpc']).optional(),
});

export type TaskDefinition = z.infer<typeof TaskDefinitionSchema>;

/**
 * Singleton TaskManager instance
 * Tasks are stored under $MAT_DATA_DIR/tasks/<engine-name>/<task>.json
 */
export const taskManager = new TaskManager(matDataPath('tasks'));

/**
 * Map stored task definition to API response format
 */
function mapTaskToResponse(task: StoredTaskDefinition): TaskDefinition {
  return {
    name: task.name,
    type: task.type,
    description: task.description,
    inputSchema: task.inputSchema,
    outputSchema: task.outputSchema,
    extensionSlot: task.extensionSlot,
    migrationExtensionSlot: task.migrationExtensionSlot,
    engineName: task.engineName,
    engineUrl: task.engineUrl,
    path: task.path,
    protocol: task.protocol,
  };
}

/**
 * List all registered tasks with optional type filtering.
 * Tasks are loaded from the filesystem and ordered by fully qualified name.
 */
export const listTasks = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'task_definitions_list',
      description:
        'List all registered task definitions. Optionally filter by type (sync, async, user) or engine name.',
    },
  })
  .input(
    z.object({
      type: z.enum(['sync', 'async', 'user']).optional(),
      engineName: z.string().optional(),
    }),
  )
  .output(
    z.object({
      tasks: z.array(TaskDefinitionSchema),
    }),
  )
  .query(async ({ input, ctx }) => {
    let tasks = await taskManager.listTasks(input.type);

    // Filter by engine name if provided
    if (input.engineName) {
      tasks = tasks.filter((task) => task.engineName === input.engineName);
    }

    // R10 for the task catalogue: a caller sees the tasks they may run somewhere,
    // and an engine operator sees them all. Filtered rather than denied — the list
    // is a legitimate question whose answer differs per caller.
    tasks = tasks.filter((task) => canSeeTaskDefinition(task.name, ctx));

    return { tasks: tasks.map(mapTaskToResponse) };
  });

/**
 * Get detailed information about a specific task.
 * Task name should be fully qualified: <engine-name>:<task-name>
 */
export const getTask = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'task_definitions_get',
      description:
        'Get detailed information about a specific task definition. Task name should be fully qualified: <engine-name>:<task-name>.',
    },
  })
  .input(
    z.object({
      name: z.string(),
    }),
  )
  .output(
    z.object({
      task: TaskDefinitionSchema,
    }),
  )
  .query(async ({ input, ctx }) => {
    const task = await taskManager.getTask(input.name);

    // A task the caller may not run reads as missing rather than forbidden, so the
    // catalogue does not confirm which tasks an engine exposes to someone who may
    // not touch any of them. (The plugin already applies the same rule; this keeps
    // the procedure honest if it is ever called another way.)
    if (!task || !canSeeTaskDefinition(task.name, ctx)) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Task ${input.name} not found`,
      });
    }

    return { task: mapTaskToResponse(task) };
  });

/**
 * Whether a task definition is visible to this caller: an engine operator sees the
 * whole catalogue, and everyone else sees the tasks they may run in some migration
 * (R5). Local mode and service principals fall out of the permission model itself.
 */
function canSeeTaskDefinition(
  taskName: string,
  ctx: AuthzContext & { authenticatedUser?: User },
): boolean {
  const principal = principalFromCaller(ctx.authenticatedUser, ctx);
  if (matches(globalPermissions(principal), 'platform:engine.view'))
    return true;
  if (principal.mode !== 'user' || !principal.userId) return false;
  return canRunTaskSomewhere(principal.userId, taskName);
}
