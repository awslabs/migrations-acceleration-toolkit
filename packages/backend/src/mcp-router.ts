/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { createNote, listNotes } from './procedures/notes/index.js';
import {
  draftWavePlan,
  getExecutionEngines,
  getExecutionInstance,
  getMigration,
  listExecutionInstances,
  listMigrations,
} from './procedures/migrations/index.js';
import {
  exportWorkflowVersion,
  getWorkflow,
  listWorkflowVersions,
  listWorkflows,
} from './procedures/workflows/index.js';
import { getTask, listTasks } from './procedures/tasks/index.js';
import {
  getTask as getTaskDefinition,
  listTasks as listTaskDefinitions,
} from './procedures/task-definitions/index.js';
import { listEngines, listMcpTools } from './procedures/engines.js';

import { getVersion } from './procedures/system.js';
import { listDockerImages } from './procedures/docker-images.js';
import { t } from './init.js';

const router = t.router;

/**
 * The MCP router is the explicit allowlist of procedures the AI agent is
 * permitted to call. It is passed to createMcpServer instead of appRouter.
 *
 * SECURITY: Adding a procedure here (or adding mcp: { enabled: true } to a
 * procedure already listed here) exposes it as an AI tool. Procedures must be
 * added deliberately after security review.
 *
 * Excluded intentionally:
 *   - kiroCredentials (credential management)
 *   - users (identity/session data)
 *   - engines.registerEngine / getEngine / deleteEngine / startEngine / stopEngine / reloadEngine / onEngineProgress
 *   - migrations.create / update / delete / planWaves / clearDraftWavePlan /
 *     startWave / start / invoke / asyncTaskCallback / userTaskCallback / subscribeState
 *   - workflows.create / update / delete / deleteVersion / clone
 *   - notes.update / delete
 *   - resources (saveDashboard / deleteDashboard and all read queries)
 *   - echo, echoSubscription, healthcheck, subscriptions
 */
export const mcpRouter = router({
  system: router({ version: getVersion }),
  dockerImages: router({ list: listDockerImages }),
  engines: router({ listEngines, listMcpTools }),
  workflows: router({
    get: getWorkflow,
    list: listWorkflows,
    listVersions: listWorkflowVersions,
    export: exportWorkflowVersion,
  }),
  migrations: router({
    getMigration,
    listMigrations,
    draftWavePlan,
    get: getExecutionInstance,
    getEngines: getExecutionEngines,
    list: listExecutionInstances,
  }),
  taskDefinitions: router({
    list: listTaskDefinitions,
    get: getTaskDefinition,
  }),
  tasks: router({ list: listTasks, get: getTask }),
  notes: router({ create: createNote, list: listNotes }),
});

export type McpRouter = typeof mcpRouter;
