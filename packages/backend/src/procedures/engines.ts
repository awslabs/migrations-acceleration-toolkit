/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as containerManager from '../services/container-manager.js';

import {
  DuplicateEngineError,
  resolveEngineUrls,
} from '../services/container-manager.js';
import {
  EngineProgressEventSchema,
  engineEvents,
} from '../services/engine-events.js';
import {
  DashboardSchema,
  EngineConfigSchema,
  EngineSettingValueSchema,
  EnginePiletSchema,
  MigrationEngineInputSchema,
  MigrationEngineSchema,
  type Dashboard,
} from '../schema/index.js';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { FilesystemWorkflowStore } from ':mat/orchestrator';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TRPCError } from '@trpc/server';
import { observable } from '@trpc/server/observable';
import { publicProcedure } from '../init.js';
import { taskManager } from './task-definitions/task-definitions.js';
import { getResourceRegistryStore } from '../services/resource-registry/index.js';
import { isReservedNamespace } from '../authz/grammar.js';
import { z } from 'zod';

const workflowStore = new FilesystemWorkflowStore();
const registry = getResourceRegistryStore();

/**
 * Rehydrate the resource registry's in-memory dimension map from persisted
 * engine records. Called at server startup so dimensions declared at discovery
 * survive a backend restart and remain available when ingesting inventory,
 * without waiting for the engine to be re-discovered.
 */
export function rehydrateRegistryDimensions(): void {
  for (const engine of containerManager.readEngines()) {
    if (engine.engineMetadataName) {
      registry.registerEngineDimensions(
        engine.engineMetadataName,
        engine.dimensions ?? [],
      );
    }
  }
}

/**
 * Helper to discover tasks from an engine after it's running.
 * Uses the container manager to wait for the engine to be ready,
 * then discovers tasks and emits a single tasks_registered event.
 *
 * @param engineId - The engine ID
 */
export async function discoverEngineTasks(engineId: string): Promise<void> {
  console.log(`[TaskDiscovery] Starting task discovery for engine ${engineId}`);

  try {
    // Emit waiting for engine event
    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'waiting_for_engine',
      message: 'Waiting for engine to be ready...',
    });

    const engineUrl = await containerManager.waitForEngineReady(engineId);

    // Emit engine ready event
    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'engine_ready',
      message: `Engine is ready at ${engineUrl}`,
    });

    // Emit discovering tasks event
    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'discovering_tasks',
      message: 'Discovering tasks...',
    });

    // Discover tasks
    const result = await taskManager.discover(engineUrl);

    // An engine's tasks are addressed as `<engineName>:<taskName>` in the
    // permission model (R5), so an engine calling itself `platform` or
    // `migration` would make its task permissions indistinguishable from the
    // platform's own. Refuse it here — where the engine's self-declared name
    // first arrives — rather than let it register and shadow them. The catch
    // below marks the engine as errored and surfaces the reason in the UI.
    if (result.engineName && isReservedNamespace(result.engineName)) {
      throw new Error(
        `Engine name "${result.engineName}" is reserved by the platform; ` +
          `rename the engine in its metadata and re-register it.`,
      );
    }

    // Validate the engine-shipped dashboards here so a malformed one is dropped
    // (logged) rather than corrupting the persisted engine record.
    const validateDashboard = (
      raw: Record<string, unknown> | undefined,
      label: string,
    ): Dashboard | undefined => {
      if (!raw) return undefined;
      const parsed = DashboardSchema.safeParse(raw);
      if (parsed.success) return parsed.data;
      console.warn(
        `[Discovery] Engine ${result.engineName} shipped an invalid ${label} dashboard; ignoring:`,
        parsed.error.message,
      );
      return undefined;
    };
    const defaultDashboard = validateDashboard(
      result.defaultDashboard,
      'default',
    );
    const migrationDashboard = validateDashboard(
      result.migrationDashboard,
      'migration',
    );

    if (result.engineName) {
      containerManager.updateEngineMetadataName(
        engineId,
        result.engineName,
        result.engineDescription,
        result.dimensions,
        defaultDashboard,
        migrationDashboard,
        result.engineVersion,
      );

      // Register the engine's declared dimensions with the resource registry so
      // its inventory can be projected into engine_tags.
      registry.registerEngineDimensions(
        result.engineName,
        result.dimensions ?? [],
      );
    }

    // Delete old engine workflows before re-registering (handles reload case)
    if (result.engineName) {
      await workflowStore.deleteEngineWorkflows(result.engineName);
    }

    // Discover and register workflows from the engine
    const engineWorkflows = await taskManager.fetchEngineWorkflows(engineUrl);
    let registeredWorkflowCount = 0;

    for (const wf of engineWorkflows) {
      const workflowType = wf.type || 'workflow';

      if (workflowType === 'migration-workflow') {
        // Migration workflow: register assessment as the primary workflow (user-visible)
        // and execution as an internal workflow (hidden, used by startWave).
        const workflowId = `${result.engineName}:${wf.id}`;

        if (wf.assessment?.bpmnXml) {
          await workflowStore.registerEngineWorkflow({
            workflowId,
            engineName: result.engineName,
            name: wf.name,
            description: wf.description,
            version: wf.version,
            xml: wf.assessment.bpmnXml,
            inputSchema: wf.assessment.inputSchema,
            outputSchema: wf.assessment.outputSchema,
            type: 'migration-workflow',
          });
          registeredWorkflowCount++;
        }

        if (wf.execution?.bpmnXml) {
          const executionId = `${workflowId}:execution`;
          await workflowStore.registerEngineWorkflow({
            workflowId: executionId,
            engineName: result.engineName,
            name: `${wf.name} (Execution)`,
            description: wf.description
              ? `${wf.description} — Execution phase (wave workflow)`
              : 'Execution phase (wave workflow)',
            version: wf.version,
            xml: wf.execution.bpmnXml,
            inputSchema: wf.execution.inputSchema,
            outputSchema: wf.execution.outputSchema,
            internal: true,
            type: 'migration-workflow',
          });
          registeredWorkflowCount++;
        }

        console.log(
          `[Discovery] Registered migration-workflow '${wf.id}' from engine ${result.engineName}`,
        );
      } else {
        // Standard workflow: register as before
        const workflowId = `${result.engineName}:${wf.id}`;
        if (wf.bpmnXml) {
          await workflowStore.registerEngineWorkflow({
            workflowId,
            engineName: result.engineName,
            name: wf.name,
            description: wf.description,
            version: wf.version,
            xml: wf.bpmnXml,
            inputSchema: wf.inputSchema,
            outputSchema: wf.outputSchema,
          });
          registeredWorkflowCount++;
        }
      }
    }

    if (registeredWorkflowCount > 0) {
      console.log(
        `[Discovery] Registered ${registeredWorkflowCount} workflow(s) from engine ${result.engineName}`,
      );
    }

    // Emit tasks_registered event with metadata
    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'tasks_registered',
      message: `Discovered ${result.tasks.length} tasks and ${engineWorkflows.length} workflows`,
      engineMetadataName: result.engineName,
      engineMetadataDescription: result.engineDescription,
      totalTasks: result.tasks.length,
    });

    // Set engine status to 'ready' after successful discovery
    containerManager.updateEngineStatus(engineId, 'ready');

    // Emit ready event
    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'ready',
      message: 'Engine is ready',
      engineMetadataName: result.engineName,
      engineMetadataDescription: result.engineDescription,
      totalTasks: result.tasks.length,
    });

    console.log(
      `[TaskDiscovery] Discovered ${result.tasks.length} tasks from engine ${result.engineName ?? engineId}`,
    );
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : 'Unknown error';
    console.error(
      `[TaskDiscovery] Failed to discover tasks for engine ${engineId}:`,
      error,
    );

    // Set engine status to 'error' on failure
    containerManager.updateEngineStatus(engineId, 'error', errorMessage);

    // Emit error event
    engineEvents.emitProgressEvent({
      engineId,
      eventType: 'error',
      message: `Task discovery failed: ${errorMessage}`,
      error: errorMessage,
    });
  }
}

/**
 * The pilet feed the UI shell boots from (design §9.1).
 *
 * Separate from `listEngines` because the two are different concerns that were
 * conflated: for an operator, listing engines is *administration* (versions,
 * containers, config, actions); for the shell it is *UI bootstrap* — which pilets
 * to load and from where. Gating both on `platform:engine.view` made the shell
 * unloadable for a user with no global permissions, which under enforcement meant
 * no app at all rather than an app with fewer options.
 *
 * So this returns only ready engines and only the fields the UI needs to *use* an
 * engine — where its pilet lives, and the dashboard it ships for a migration — and
 * its policy entry is `public` in the same sense as `users.getCurrentUser`: it
 * reveals which engines this installation runs, which every signed-in user learns
 * from the first migration they open. None of the administrative payload
 * (containers, ports, image, config, error state) is here.
 *
 * The migration and task pages read this too, not just the shell: they resolve an
 * engine's URL to mount its pilet, and a *member* of a migration holds no global
 * engine permission. Before this, enforcing meant those pages lost their engine UI.
 */
export const listEnginePilets = publicProcedure
  .output(z.object({ engines: z.array(EnginePiletSchema) }))
  .query(async () => {
    const engines = await containerManager.getAllEnginesWithPortStatus();

    return {
      engines: engines
        .filter((engine) => engine.status === 'ready' && engine.engineUrl)
        .map((engine) => ({
          id: engine.id,
          name: engine.engineMetadataName ?? engine.name,
          engineUrl: engine.engineUrl as string,
          migrationDashboard: engine.migrationDashboard,
        })),
    };
  });

// query to list all registred migration engines
export const listEngines = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'engines_list',
      description:
        'List all registered migration engines with their current status and port information.',
    },
  })
  .output(
    z.object({
      engines: z.array(MigrationEngineSchema),
    }),
  )
  .query(async () => {
    const engines = await containerManager.getAllEnginesWithPortStatus();
    return { engines };
  });

// query to get a single engine by ID
export const getEngine = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'engines_get',
      description:
        'Get a single migration engine by its ID. Returns engine details including status and port information.',
    },
  })
  .input(z.object({ engineId: z.string() }))
  .output(
    z.object({
      engine: MigrationEngineSchema.nullable(),
    }),
  )
  .query(async ({ input }) => {
    const engine = await containerManager.getEngineWithPortStatus(
      input.engineId,
    );
    return { engine };
  });

export const registerEngine = publicProcedure
  .input(MigrationEngineInputSchema)
  .output(
    z.object({
      success: z.boolean(),
      engineId: z.string(),
    }),
  )
  .mutation(async ({ input }) => {
    let engineId: string;
    try {
      engineId = await containerManager.registerEngine(input);
    } catch (e) {
      if (e instanceof DuplicateEngineError) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: e.message,
        });
      }
      throw e;
    }

    // Start task discovery in the background (don't await)
    discoverEngineTasks(engineId).catch((error) => {
      console.error(
        `[TaskDiscovery] Background task discovery failed for engine ${engineId}:`,
        error,
      );
    });

    return { success: true, engineId };
  });

export const stopEngine = publicProcedure
  .input(
    z.object({
      engineId: z.string(),
    }),
  )
  .output(z.object({ success: z.boolean(), engineId: z.string() }))
  .mutation(async ({ input }) => {
    await containerManager.stopEngine(input.engineId);
    return { success: true, engineId: input.engineId };
  });

export const startEngine = publicProcedure
  .input(z.object({ engineId: z.string() }))
  .output(z.object({ success: z.boolean(), engineId: z.string() }))
  .mutation(async ({ input }) => {
    await containerManager.startEngine(input.engineId);

    // Start task discovery in the background (don't await)
    discoverEngineTasks(input.engineId).catch((error) => {
      console.error(
        `[TaskDiscovery] Background task discovery failed for engine ${input.engineId}:`,
        error,
      );
    });

    return { success: true, engineId: input.engineId };
  });

export const reloadEngine = publicProcedure
  .input(z.object({ engineId: z.string() }))
  .output(z.object({ success: z.boolean(), engineId: z.string() }))
  .mutation(async ({ input }) => {
    await containerManager.reloadEngine(input.engineId);

    // Start task discovery in the background (don't await)
    discoverEngineTasks(input.engineId).catch((error) => {
      console.error(
        `[TaskDiscovery] Background task discovery failed for engine ${input.engineId}:`,
        error,
      );
    });

    return { success: true, engineId: input.engineId };
  });

export const changeEngineVersion = publicProcedure
  .input(
    z.object({
      engineId: z.string(),
      /** Full `repo:tag` reference of the version to switch to */
      dockerImageName: z.string(),
      version: z.string(),
    }),
  )
  .output(z.object({ success: z.boolean(), engineId: z.string() }))
  .mutation(async ({ input }) => {
    try {
      await containerManager.changeEngineVersion(
        input.engineId,
        input.dockerImageName,
        input.version,
      );
    } catch (e) {
      // A cross-repository switch is a bad request, not a server fault.
      if (e instanceof Error && e.message.includes('same image repository')) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: e.message });
      }
      throw e;
    }

    // Re-discover against the newly selected version: its tasks, workflows and
    // dimensions may differ from the version being replaced.
    discoverEngineTasks(input.engineId).catch((error) => {
      console.error(
        `[TaskDiscovery] Background task discovery failed for engine ${input.engineId}:`,
        error,
      );
    });

    return { success: true, engineId: input.engineId };
  });

export const deleteEngine = publicProcedure
  .input(z.object({ engineId: z.string() }))
  .output(z.object({ success: z.boolean(), engineId: z.string() }))
  .mutation(async ({ input }) => {
    // Get the persisted engine metadata name before deletion
    const engineMetadataName = containerManager.getEngineMetadataName(
      input.engineId,
    );

    // Delete the engine container
    await containerManager.deleteEngine(input.engineId);

    // Delete tasks and workflows using the persisted engine metadata name
    if (engineMetadataName) {
      try {
        await taskManager.deleteEngineTasks(engineMetadataName);
        console.log(
          `[TaskDiscovery] Deleted tasks for engine ${engineMetadataName}`,
        );
      } catch (error) {
        console.warn(
          `[TaskDiscovery] Failed to delete tasks for engine ${engineMetadataName}:`,
          error,
        );
      }

      try {
        const deletedWorkflows =
          await workflowStore.deleteEngineWorkflows(engineMetadataName);
        if (deletedWorkflows > 0) {
          console.log(
            `[Discovery] Deleted ${deletedWorkflows} workflow(s) for engine ${engineMetadataName}`,
          );
        }
      } catch (error) {
        console.warn(
          `[Discovery] Failed to delete workflows for engine ${engineMetadataName}:`,
          error,
        );
      }
    } else {
      console.log(
        `[TaskDiscovery] No engine metadata name found for ${input.engineId}, skipping task/workflow deletion`,
      );
    }

    return { success: true, engineId: input.engineId };
  });

/**
 * List MCP tools available from an engine's MCP server.
 * Connects to the engine's MCP server using the @modelcontextprotocol/sdk client
 * and retrieves the list of available tools.
 */
export const listMcpTools = publicProcedure
  .input(z.object({ engineId: z.string() }))
  .output(
    z.object({
      tools: z.array(
        z.object({
          name: z.string(),
          title: z.string().optional(),
          description: z.string().optional(),
          inputSchema: z.any().optional(),
          outputSchema: z.any().optional(),
          // MCP tool behaviour hints (see MCP spec Tool.annotations); forwarded
          // so the UI can flag read-only vs write tools.
          annotations: z
            .object({
              readOnlyHint: z.boolean().optional(),
              destructiveHint: z.boolean().optional(),
              idempotentHint: z.boolean().optional(),
              openWorldHint: z.boolean().optional(),
            })
            .optional(),
        }),
      ),
    }),
  )
  .query(async ({ input }) => {
    const engine = await containerManager.getEngineWithPortStatus(
      input.engineId,
    );

    if (!engine) {
      throw new Error(`Engine with id ${input.engineId} not found`);
    }

    if (engine.status !== 'ready') {
      throw new Error(
        `Engine ${input.engineId} is not ready (status: ${engine.status})`,
      );
    }

    const engineUrls = resolveEngineUrls(input.engineId, engine.portStatus);

    if (!engineUrls.mcp) {
      throw new Error(
        `Engine ${input.engineId} does not have an MCP port exposed`,
      );
    }

    const transport = new StreamableHTTPClientTransport(
      new URL(engineUrls.mcp),
    );
    const client = new Client({
      name: 'mat-backend',
      version: '1.0.0',
    });

    try {
      await client.connect(transport);
      const result = await client.listTools();

      return {
        tools: result.tools.map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema as Record<string, unknown> | undefined,
          outputSchema: tool.outputSchema as
            | Record<string, unknown>
            | undefined,
          annotations: tool.annotations,
        })),
      };
    } finally {
      try {
        await client.close();
      } catch {
        // Ignore close errors
      }
    }
  });

/**
 * Resolve a ready engine's internal API base URL, or throw a TRPCError. Shared
 * by the engine-config proxy procedures.
 */
async function resolveReadyEngineApiUrl(engineId: string): Promise<string> {
  const engine = await containerManager.getEngineWithPortStatus(engineId);
  if (!engine) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: `Engine with id ${engineId} not found`,
    });
  }
  if (engine.status !== 'ready') {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: `Engine ${engineId} is not ready (status: ${engine.status})`,
    });
  }
  const engineUrls = resolveEngineUrls(engineId, engine.portStatus);
  if (!engineUrls.api) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: `Engine ${engineId} does not have an API URL`,
    });
  }
  return engineUrls.api;
}

/**
 * Fetch an engine's declared configuration schema + current values by proxying
 * to its `GET /.mat/config`. Engines that don't implement the endpoint return
 * 404 → we surface `NOT_FOUND` so the UI simply omits a config tab for them.
 */
export const getEngineConfig = publicProcedure
  .input(z.object({ engineId: z.string() }))
  .output(EngineConfigSchema)
  .query(async ({ input }) => {
    const apiUrl = await resolveReadyEngineApiUrl(input.engineId);
    let resp: Response;
    try {
      resp = await fetch(`${apiUrl}/.mat/config`, {
        headers: { Accept: 'application/json' },
      });
    } catch (error) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Failed to reach engine ${input.engineId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
    if (resp.status === 404) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Engine ${input.engineId} does not expose configuration`,
      });
    }
    if (!resp.ok) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Engine ${input.engineId} config request failed (${resp.status})`,
      });
    }
    // Validate the engine's response against our mirror schema.
    return EngineConfigSchema.parse(await resp.json());
  });

/**
 * Push a configuration update to an engine by proxying to its
 * `PUT /.mat/config`. The engine validates + persists and returns the resulting
 * schema + values, which we validate and return.
 */
export const updateEngineConfig = publicProcedure
  .input(
    z.object({
      engineId: z.string(),
      values: z.record(z.string(), EngineSettingValueSchema),
    }),
  )
  .output(EngineConfigSchema)
  .mutation(async ({ input }) => {
    const apiUrl = await resolveReadyEngineApiUrl(input.engineId);
    let resp: Response;
    try {
      resp = await fetch(`${apiUrl}/.mat/config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ values: input.values }),
      });
    } catch (error) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Failed to reach engine ${input.engineId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
    if (resp.status === 404) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Engine ${input.engineId} does not expose configuration`,
      });
    }
    if (!resp.ok) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: `Engine ${input.engineId} config update failed (${resp.status})`,
      });
    }
    return EngineConfigSchema.parse(await resp.json());
  });

/**
 * Unified subscription to receive all engine progress events.
 * This single subscription replaces the previous separate subscriptions
 * for container status and task discovery.
 */
export const onEngineProgress = publicProcedure
  .input(
    z.object({
      engineId: z.string().optional(),
    }),
  )
  .subscription(({ input }) => {
    return observable<z.infer<typeof EngineProgressEventSchema>>((emit) => {
      const onProgress = (event: z.infer<typeof EngineProgressEventSchema>) => {
        if (!input.engineId || event.engineId === input.engineId) {
          emit.next(event);
        }
      };

      engineEvents.on('progress', onProgress);

      return () => {
        engineEvents.off('progress', onProgress);
      };
    });
  });
