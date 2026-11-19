/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../../init.js';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { seedMigrationRoles } from '../../authz/seed.js';
import { migrationVisibility } from '../../authz/visibility.js';
import { redactUnrunnableTaskTokens } from '../../authz/engine-tasks.js';
import { getPermissionStore } from '../../services/permissions/permission-store.js';
import { type User, zAsyncIterable } from ':mat/common';
import {
  StartExecutionInputSchema,
  GetExecutionInputSchema,
  ListExecutionsInputSchema,
  InvokeItemInputSchema,
  SubscribeExecutionInputSchema,
  EngineCallbackInputSchema,
  ExecutionInstanceApiSchema,
  ListExecutionsOutputSchema,
} from '../../schema/executions.js';
import {
  CreateMigrationInputSchema,
  GetMigrationInputSchema,
  ListMigrationsInputSchema,
  StartWaveInputSchema,
  PlanWavesInputSchema,
  UpdateMigrationInputSchema,
  DeleteMigrationInputSchema,
  MigrationSchema,
} from '../../schema/migrations.js';
import {
  WorkflowOrchestrator,
  type ExecutionInstance,
  type ExecutionInstanceSummary,
  type ExecutionItem,
} from ':mat/orchestrator';
import { MigrationStore } from '../../services/migration-store.js';
import {
  assertExecutionAccess,
  canAccessMigration,
  migrationsByExecutionId,
  requireAccessibleMigration,
} from '../../services/migration-guard.js';
import * as containerManager from '../../services/container-manager.js';
import {
  isTerminalWaveStatus,
  isTerminalMigrationStatus,
} from '../../schema/migrations.js';
import type { Migration } from '../../schema/migrations.js';
import { GetWorkflowOutputSchema } from '../workflows/workflows.js';
import { ResourceRegistryIngest } from './resource-registry-ingest.js';
import { evaluateWaveStart } from './wave-start-eligibility.js';
import { applyWaveExclusions } from './wave-exclusions.js';
import {
  applyWaveMoves,
  entityIdsToStart,
  retargetMovedEntities,
  wavePlanInputError,
} from './wave-moves.js';

const orchestrator = new WorkflowOrchestrator();
const migrationStore = new MigrationStore();

// ─── Migration Procedures ───────────────────────────────────────────────────

/**
 * Create a new migration.
 * Generates a migration UUID, starts the workflow, and stores the migration entity.
 */
export const createMigration = publicProcedure
  .input(CreateMigrationInputSchema)
  .output(z.object({ migration: MigrationSchema }))
  .mutation(async ({ input, ctx }) => {
    const migrationId = randomUUID();

    try {
      // Start the workflow with migrationId in the input
      const instance = await orchestrator.startWorkflow(
        input.workflowId,
        input.version,
        { ...input.input, migrationId },
        { name: input.name, tags: input.tags },
      );

      // Persist the owning engine as a fast path for resource-registry writes
      // (the registry hooks fall back to this same lookup if it is absent).
      const engineName = await registryIngest.engineNameForWorkflow(
        input.workflowId,
      );

      // Create the migration entity
      const migration: Migration = {
        id: migrationId,
        name: input.name,
        description: input.description,
        tags: input.tags,
        engineName,
        workflowId: input.workflowId,
        workflowVersion: input.version,
        phase: 'assessment',
        status: 'running',
        assessmentExecutionId: instance.instanceId,
        entities: [],
        createdBy: ctx.authenticatedUser?.username,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await migrationStore.create(migration);

      // The creator is the owner and holds Migration Admin from the outset
      // (R3, R7), and the migration is seeded with the roles of the chosen role
      // template — the default one when the caller named none. Seeding never
      // throws: ownership alone already grants full permissions, so a failure
      // here costs the roles, not the migration.
      seedMigrationRoles(migrationId, migration.createdBy, undefined, {
        applyRoleTemplate: true,
        roleTemplateId: input.roleTemplateId,
      });

      return { migration };
    } catch (error) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message:
          error instanceof Error ? error.message : 'Failed to create migration',
      });
    }
  });

/**
 * Get a migration by ID.
 */
export const getMigration = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'migration_get',
      description:
        'Get a migration by its ID. Returns the full migration entity including: entities (items to be migrated) with their metadata, the current wavePlan with wave assignments and statuses, any pending draftWavePlan proposed by the AI agent, migration phase (assessment/planning/executing), and aggregate status.',
    },
  })
  .input(GetMigrationInputSchema)
  .output(z.object({ migration: MigrationSchema }))
  .query(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    return { migration };
  });

/**
 * The workflow a migration runs, readable by anyone who may view the migration.
 *
 * `workflows.get` is **workflow administration** — it serves the authoring surface and
 * is gated by `platform:workflow.view`. But a migration's own pages need the same
 * definition just to draw themselves: the task board, the phase diagram and the
 * heading all come from that XML, and the people who open those pages are *members* of
 * the migration, who hold no global workflow permission. Under enforcement that left
 * the migration page loading forever — the same conflation §9.1 found in the engine
 * list, in a second place.
 *
 * So this is the migration-scoped read of the same thing: the caller must be able to
 * view *this migration* (`migration:details.view`), and the workflow is taken from the
 * migration record rather than from the request, so it cannot be used to read an
 * unrelated workflow.
 */
export const getMigrationWorkflow = publicProcedure
  .input(
    z.object({
      migrationId: z.string(),
      /**
       * Which of the pair to return. A migration workflow has an `:execution` twin
       * holding the per-wave view; the board needs both.
       */
      target: z.enum(['migration', 'execution']).default('migration'),
    }),
  )
  .output(GetWorkflowOutputSchema)
  .query(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const workflowId =
      input.target === 'execution'
        ? `${migration.workflowId}:execution`
        : migration.workflowId;

    const workflowStore = orchestrator.getWorkflowStore();
    const workflowData = await workflowStore.getWorkflow(workflowId);
    if (!workflowData) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Workflow ${workflowId} not found`,
      });
    }

    const requested =
      migration.workflowVersion && migration.workflowVersion !== 'latest'
        ? await workflowStore.getWorkflowVersion(
            workflowId,
            migration.workflowVersion,
          )
        : undefined;

    return {
      workflow: workflowData.workflow,
      versions: workflowData.versions,
      version: requested ?? workflowData.latestVersion,
    };
  });

// ─── Resource Registry Ingest ───────────────────────────────────────────────

// Funnels migration/workflow activity into the resource registry. Uses the
// shared store by default; the engine-name lookup reads the owning engine off
// the workflow record via the orchestrator (injected here to keep the ingest
// module free of orchestrator coupling).
const registryIngest = new ResourceRegistryIngest(
  undefined,
  async (workflowId) => {
    try {
      const workflow = await orchestrator
        .getWorkflowStore()
        .getWorkflow(workflowId);
      return workflow?.workflow.engineName;
    } catch {
      return undefined;
    }
  },
);

/**
 * Moves the entities a user task callback reports in `output.movedEntities`
 * out of its started wave into the waves the operator picked, and points
 * their resources at the wave they went to. Runs before the exclusions the
 * same callback carries, which list the moved entities too, so those are not
 * marked `skipped` over it. Best-effort, like the registry: the engine has
 * already completed its task, so a failure here is logged, not raised.
 */
async function recordWaveMoves(
  metadata: { migrationId?: string; waveId?: string },
  output: Record<string, unknown> | undefined,
): Promise<void> {
  if (output?.movedEntities === undefined) return;
  if (!metadata.migrationId || !metadata.waveId) return;
  try {
    const migration = await migrationStore.get(metadata.migrationId);
    const waves = migration?.wavePlan?.waves;
    const source = waves?.find((w) => w.id === metadata.waveId);
    if (!migration || !waves || !source || source.status !== 'executing') {
      return;
    }

    const result = applyWaveMoves(waves, source, output.movedEntities, {
      now: new Date().toISOString(),
      newWaveId: randomUUID,
    });
    if (!result) return;
    await migrationStore.update(migration.id, {
      wavePlan: migration.wavePlan,
    });
    for (const toWaveId of new Set(result.moved.map((m) => m.toWaveId))) {
      const target = waves.find((w) => w.id === toWaveId);
      if (!target) continue;
      await registryIngest.emitWaveStatus(migration, target, {
        only: result.moved
          .filter((m) => m.toWaveId === toWaveId)
          .map((m) => m.entityId),
      });
    }
    console.log(
      `[WaveMoves] Wave ${source.id}: ${result.moved.map((m) => `${m.entityId} → ${m.toWaveId}`).join(', ')}${result.createdWave ? ` (created wave '${result.createdWave.name}')` : ''}`,
    );
  } catch (err) {
    console.warn(
      `[WaveMoves] Not recorded for wave ${metadata.waveId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Records the wave's excluded entities a task callback carries (Stage 6) and
 * marks their resources. Awaited before the callback resumes the workflow, so
 * a wave that fails because its last entity was excluded already has them
 * `skipped` when the failure is recorded. Best-effort, like the registry.
 */
async function recordWaveExclusions(
  metadata: { migrationId?: string; waveId?: string },
  output: Record<string, unknown> | undefined,
): Promise<void> {
  if (output?.excludedEntities === undefined) return;
  if (!metadata.migrationId || !metadata.waveId) return;
  try {
    const migration = await migrationStore.get(metadata.migrationId);
    const wave = migration?.wavePlan?.waves.find(
      (w) => w.id === metadata.waveId,
    );
    if (!migration || !wave || wave.status !== 'executing') return;

    const change = applyWaveExclusions(wave, output.excludedEntities);
    if (!change) return;
    await migrationStore.update(migration.id, {
      wavePlan: migration.wavePlan,
    });
    // A moved entity's resource follows the wave it went to.
    const moved = wave.movedEntities ?? {};
    await registryIngest.emitWaveExclusions(migration, wave, {
      excluded: change.excluded.filter((id) => !(id in moved)),
      restored: change.restored.filter((id) => !(id in moved)),
    });
  } catch (err) {
    console.warn(
      `[WaveExclusions] Not recorded for wave ${metadata.waveId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

// ─── Assessment Completion Listener ─────────────────────────────────────────
// Listen for workflow completion events and auto-start the execution workflow
// when an assessment workflow ends.

async function handleAssessmentCompletion(
  executionInstanceId: string,
): Promise<void> {
  // Find the migration that has this execution as its assessment
  const migration =
    await migrationStore.findByAssessmentExecution(executionInstanceId);
  if (!migration || migration.phase !== 'assessment') return;

  console.log(
    `[AssessmentListener] Assessment completed for migration ${migration.id}, extracting entities...`,
  );

  try {
    // The process.end event may fire before the instance is fully saved to disk.
    // Retry a few times with a short delay to allow the save to complete.
    let execution: Awaited<
      ReturnType<typeof orchestrator.getExecutionInstance>
    > | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const result =
        await orchestrator.getExecutionInstance(executionInstanceId);
      if (result.status === 'end') {
        execution = result;
        break;
      }
    }
    if (!execution) return;

    // Extract entities from workflow output (must be declared via BPMN output mapping)
    const output = execution.output || {};
    const rawEntities: Array<Record<string, unknown>> = Array.isArray(
      output.entities,
    )
      ? (output.entities as Array<Record<string, unknown>>)
      : [];

    // Resources the engine reported as out of scope (`status: 'skipped'`) are
    // still tracked in the resource registry (ingested from the raw output
    // below) but are excluded from the migration entirely — they are neither
    // planned into a wave nor required by wave-plan validation.
    const inScopeEntities = rawEntities.filter((e) => e.status !== 'skipped');

    const entities = inScopeEntities.map((e) => ({
      id: String(e.id || ''),
      name: String(e.name || ''),
      ...(e.metadata
        ? { metadata: e.metadata as Record<string, unknown> }
        : {}),
    }));

    const waveEntityIds = inScopeEntities.map((e) => String(e.id || ''));

    // Auto-create a single wave containing the in-scope entities (user can
    // re-plan before starting).
    const wavePlan =
      waveEntityIds.length > 0
        ? {
            waves: [
              {
                id: randomUUID(),
                name: 'Wave 1',
                order: 1,
                entityIds: waveEntityIds,
                status: 'planned' as const,
              },
            ],
            updatedAt: new Date().toISOString(),
          }
        : undefined;

    if (wavePlan) {
      await migrationStore.update(migration.id, {
        entities,
        wavePlan,
        sharedContext: output,
        phase: 'planning',
        status: 'running',
      });

      console.log(
        `[AssessmentListener] Extracted ${entities.length} entities for migration ${migration.id}, phase → planning`,
      );
    } else {
      await migrationStore.update(migration.id, {
        status: 'completed',
        phase: 'planning',
      });
    }

    await registryIngest.ingestAssessmentInventory(migration, output);
  } catch (err) {
    console.error(
      `[AssessmentListener] Error handling assessment completion for migration ${migration.id}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Handle assessment execution failure. The wave rollup handles execution-phase
 * failures; this covers the assessment phase, which has no wave to key off of.
 */
async function handleAssessmentFailure(
  executionInstanceId: string,
): Promise<void> {
  const migration =
    await migrationStore.findByAssessmentExecution(executionInstanceId);
  if (!migration || migration.phase !== 'assessment') return;
  if (isTerminalMigrationStatus(migration.status)) return;

  const statusReason = await getExecutionFailureReason(executionInstanceId);

  await migrationStore.update(migration.id, {
    status: 'failed',
    ...(statusReason ? { statusReason } : {}),
  });

  console.log(
    `[AssessmentListener] Assessment failed for migration ${migration.id}, status → failed`,
  );
}

/**
 * Extract the error message from the failed item of a terminated execution,
 * for display as the migration's statusReason.
 */
async function getExecutionFailureReason(
  executionInstanceId: string,
): Promise<string | undefined> {
  try {
    const instance =
      await orchestrator.getExecutionInstance(executionInstanceId);
    const failedItem = instance.items.find(
      (item) => item.status === 'error' && item.error,
    );
    return failedItem?.error;
  } catch {
    return undefined;
  }
}

/**
 * Handle wave execution completion or failure.
 * Updates the wave status and recalculates the aggregate migration status.
 */
async function handleWaveExecutionEvent(
  executionInstanceId: string,
  terminalStatus: 'completed' | 'failed',
): Promise<void> {
  // Search all migrations for a wave with this execution ID
  const { migrations: allMigrations } = await migrationStore.list();
  for (const migration of allMigrations) {
    if (!migration.wavePlan?.waves) continue;
    if (isTerminalMigrationStatus(migration.status)) continue;

    const wave = migration.wavePlan.waves.find(
      (w) => w.executionId === executionInstanceId,
    );
    if (!wave || wave.status !== 'executing') continue;

    // Update wave status
    wave.status = terminalStatus;
    if (terminalStatus === 'completed') {
      wave.completedAt = new Date().toISOString();
    }

    // Calculate aggregate migration status
    const allWavesTerminal = migration.wavePlan.waves.every((w) =>
      isTerminalWaveStatus(w.status),
    );
    const anyFailed = migration.wavePlan.waves.some(
      (w) => w.status === 'failed',
    );

    const updates: Record<string, unknown> = {
      wavePlan: migration.wavePlan,
    };

    if (allWavesTerminal) {
      updates.status = anyFailed ? 'failed' : 'completed';
    }

    await migrationStore.update(migration.id, updates);

    await registryIngest.emitWaveStatus(migration, wave);

    console.log(
      `[WaveListener] Wave '${wave.name}' ${terminalStatus} for migration ${migration.id}`,
    );
    return;
  }
}

// Subscribe to workflow completion events in the background
(async () => {
  try {
    for await (const event of orchestrator.subscribeToAllEvents()) {
      if (!event.instanceId) continue;

      if (event.type === 'process.end') {
        // Could be assessment completion or wave completion
        handleAssessmentCompletion(event.instanceId).catch((err) => {
          console.warn(
            `[AssessmentListener] Error:`,
            err instanceof Error ? err.message : err,
          );
        });
        handleWaveExecutionEvent(event.instanceId, 'completed').catch((err) => {
          console.warn(
            `[WaveListener] Error:`,
            err instanceof Error ? err.message : err,
          );
        });
      } else if (event.type === 'process.terminated') {
        handleAssessmentFailure(event.instanceId).catch((err) => {
          console.warn(
            `[AssessmentListener] Error:`,
            err instanceof Error ? err.message : err,
          );
        });
        handleWaveExecutionEvent(event.instanceId, 'failed').catch((err) => {
          console.warn(
            `[WaveListener] Error:`,
            err instanceof Error ? err.message : err,
          );
        });
      }
    }
  } catch (err) {
    console.error(
      `[EventListener] Event subscription failed:`,
      err instanceof Error ? err.message : err,
    );
  }
})();

// A migration's workflow display name lives on the versioned workflow record,
// not the migration entity. Resolve each distinct workflowId:version once
// (migrations commonly share a workflow) and attach the name to each. Keyed
// via JSON.stringify so no delimiter can collide with id/version contents.
async function attachWorkflowNames<T extends Migration>(
  migrations: T[],
): Promise<(T & { workflowName?: string })[]> {
  const workflowStore = orchestrator.getWorkflowStore();
  const versionKey = (workflowId: string, version: string) =>
    JSON.stringify([workflowId, version]);

  const uniqueVersions = new Map<string, [string, string]>();
  for (const m of migrations) {
    uniqueVersions.set(versionKey(m.workflowId, m.workflowVersion), [
      m.workflowId,
      m.workflowVersion,
    ]);
  }

  const nameByVersion = new Map<string, string | undefined>();
  await Promise.all(
    [...uniqueVersions].map(async ([key, [workflowId, version]]) => {
      const workflowVersion = await workflowStore
        .getWorkflowVersion(workflowId, version)
        .catch(() => null);
      nameByVersion.set(key, workflowVersion?.name);
    }),
  );

  return migrations.map((migration) => ({
    ...migration,
    workflowName: nameByVersion.get(
      versionKey(migration.workflowId, migration.workflowVersion),
    ),
  }));
}

/**
 * List all migrations.
 */
export const listMigrations = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'migration_list',
      description:
        'List all migrations. Returns migration summaries including id, name, phase (assessment/planning/executing), status, entities, and wave plan. Use this to find a migration by name when the user does not provide an ID.',
    },
  })
  .input(ListMigrationsInputSchema)
  .output(
    z.object({
      migrations: z.array(
        MigrationSchema.extend({ workflowName: z.string().optional() }),
      ),
      total: z.number().int().nonnegative(),
    }),
  )
  .query(async ({ input, ctx }) => {
    // Fetched unpaginated so access filtering happens before the page is cut:
    // filtering afterwards would return short pages and a `total` counting
    // migrations the caller cannot see.
    const result = await migrationStore.list({ status: input.status });

    // R10: filtered against the caller's visibility scope, which resolves
    // membership with one indexed query and is memoised per request (§7.1).
    const { visible: scope } = await migrationVisibility(
      ctx.authenticatedUser,
      ctx,
    );
    const visible =
      scope === 'all'
        ? result.migrations
        : result.migrations.filter((migration) => scope.has(migration.id));

    const offset = input.offset ?? 0;
    const page = visible.slice(
      offset,
      input.limit === undefined ? undefined : offset + input.limit,
    );

    // Attach each migration's workflow display name (resolved once per
    // distinct version).
    const migrations = await attachWorkflowNames(page);

    return { migrations, total: visible.length };
  });

/**
 * Plan waves for a migration — assign entities to named, ordered waves.
 */
export const planWaves = publicProcedure
  .input(PlanWavesInputSchema)
  .output(z.object({ migration: MigrationSchema }))
  .mutation(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    if (migration.phase !== 'planning' && migration.phase !== 'executing') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Cannot plan waves when migration phase is '${migration.phase}'`,
      });
    }

    const planError = wavePlanInputError(
      migration.entities.map((e) => e.id),
      input.waves,
      migration.wavePlan?.waves ?? [],
    );
    if (planError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: planError });
    }

    // Build a map of existing waves by ID to preserve started wave state
    const existingWaveMap = new Map(
      (migration.wavePlan?.waves ?? []).map((w) => [w.id, w]),
    );

    const wavePlan = {
      waves: input.waves.map((w) => {
        // Preserve existing wave state for started waves
        const existing = w.id ? existingWaveMap.get(w.id) : undefined;
        if (existing && existing.status !== 'planned') {
          return {
            ...existing,
            order: w.order,
            // Preserve name changes even for started waves? No — lock it.
            // name: w.name,
          };
        }
        return {
          id: w.id || randomUUID(),
          name: w.name,
          description: w.description,
          order: w.order,
          entityIds: w.entityIds,
          status: 'planned' as const,
          config: w.config,
        };
      }),
      updatedAt: new Date().toISOString(),
    };
    retargetMovedEntities(wavePlan.waves);

    const updated = await migrationStore.update(input.migrationId, {
      wavePlan,
      draftWavePlan: undefined,
    });

    return { migration: updated };
  });

/**
 * Draft a wave plan for a migration — writes to draftWavePlan for user review.
 * Same validation as planWaves but does not modify the active wavePlan.
 */
export const draftWavePlan = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'migration_draft_waves',
      description:
        'Draft a wave plan for a migration by assigning entities to named, ordered waves. ' +
        'This creates a DRAFT that the user must review and confirm in the UI before it takes effect. ' +
        'WORKFLOW: (1) First call migration_get to retrieve the full list of entity IDs, their metadata, and any existing wave plan. ' +
        '(2) Propose a wave plan to the user in the chat and get their confirmation before drafting. ' +
        '(3) Call this tool with the complete wave assignment. The draft will appear on the wave planning page for the user to review and save. ' +
        'CONSTRAINTS: Every entity in the migration MUST be assigned to exactly one wave. No entity can appear in multiple waves. No wave can be empty. ' +
        'Waves that have already started (status != "planned") cannot be modified or removed — pass their existing id and unchanged entityIds. ' +
        "An entity listed in a started wave's movedEntities was moved to another wave: it stays in that started wave's entityIds and is counted only in the wave that holds it now. " +
        'The migration must be in "planning" or "executing" phase. ' +
        'INPUT: migrationId and an array of waves, each with: name (string), order (1-based integer), entityIds (array of entity ID strings), and optionally id (required for started waves) and config (object). ' +
        'GROUPING STRATEGIES: Users may ask to group entities by any metadata field available on the entities. ' +
        "Use the metadata from migration_get to partition entities according to the user's criteria.",
    },
  })
  .input(PlanWavesInputSchema)
  .output(z.object({ migration: MigrationSchema }))
  .mutation(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    if (migration.phase !== 'planning' && migration.phase !== 'executing') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Cannot draft waves when migration phase is '${migration.phase}'`,
      });
    }

    const planError = wavePlanInputError(
      migration.entities.map((e) => e.id),
      input.waves,
      migration.wavePlan?.waves ?? [],
    );
    if (planError) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: planError });
    }

    const existingWaveMap = new Map(
      (migration.wavePlan?.waves ?? []).map((w) => [w.id, w]),
    );

    const draft = {
      waves: input.waves.map((w) => {
        const existing = w.id ? existingWaveMap.get(w.id) : undefined;
        if (existing && existing.status !== 'planned') {
          return { ...existing, order: w.order };
        }
        return {
          id: w.id || randomUUID(),
          name: w.name,
          description: w.description,
          order: w.order,
          entityIds: w.entityIds,
          status: 'planned' as const,
          config: w.config,
        };
      }),
      updatedAt: new Date().toISOString(),
    };
    retargetMovedEntities(draft.waves);

    const updated = await migrationStore.update(input.migrationId, {
      draftWavePlan: draft,
    });

    return { migration: updated };
  });

/**
 * Clear the draft wave plan for a migration.
 */
export const clearDraftWavePlan = publicProcedure
  .input(z.object({ migrationId: z.string() }))
  .output(z.object({ migration: MigrationSchema }))
  .mutation(async ({ input, ctx }) => {
    await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const updated = await migrationStore.update(input.migrationId, {
      draftWavePlan: undefined,
    });

    return { migration: updated };
  });

/**
 * Start a specific wave — starts the execution workflow with the wave's entities.
 *
 * Accepts a `failed` wave as well as a `planned` one (I-37). A wave whose
 * execution instance terminated used to be a dead end: `startWave` rejected
 * anything but `planned`, nothing else transitioned a wave out of `failed`, and
 * `cancelMigration` only moves waves *into* it. On a real Path B run a single
 * Async Task failing on an IAM permission left the whole wave unreachable, and
 * the only way forward was hand-editing the migration JSON on disk. Re-running
 * starts a fresh execution instance from the top of the workflow rather than
 * resuming the terminated one — that instance is gone, and the workflow's own
 * steps are written to be re-runnable (they no-op or re-derive when the work is
 * already done). I-36's boundary error events are the other half of this: they
 * park a recoverable failure at a User Task so it never reaches `failed` in the
 * first place.
 */
export const startWave = publicProcedure
  .input(StartWaveInputSchema)
  .output(z.object({ migration: MigrationSchema }))
  .mutation(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    if (!migration.wavePlan) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Migration has no wave plan',
      });
    }

    const wave = migration.wavePlan.waves.find((w) => w.id === input.waveId);
    if (!wave) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Wave ${input.waveId} not found`,
      });
    }

    const eligibility = evaluateWaveStart(wave.status, migration.status);
    if (!eligibility.startable) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Wave '${wave.name}' cannot be started (${eligibility.reason})`,
      });
    }
    const { isRerun } = eligibility;

    // Resolve full entity objects for this wave. Ones moved to another wave
    // are left out: on a re-run they belong to the wave they went to.
    const entities = entityIdsToStart(wave).map((eid) => {
      const entity = migration.entities.find((e) => e.id === eid);
      if (!entity) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Entity '${eid}' not found in migration`,
        });
      }
      return entity;
    });

    // Determine the execution workflow ID
    // For migration-workflows: {workflowId}:execution
    const executionWorkflowId = `${migration.workflowId}:execution`;

    // Start the execution workflow with wave-specific input
    const execution = await orchestrator.startWorkflow(
      executionWorkflowId,
      migration.workflowVersion,
      {
        migrationId: migration.id,
        waveId: wave.id,
        waveName: wave.name,
        waveOrder: wave.order,
        entities,
        sharedContext: migration.sharedContext || {},
        config: wave.config || {},
      },
      { name: `${migration.name} - ${wave.name}` },
    );

    // Update wave status. `executionId` is overwritten with the new instance —
    // the terminated one it replaces must not stay recorded here, or
    // `handleWaveExecutionEvent` would still resolve this wave from the dead
    // instance's id.
    wave.status = 'executing';
    wave.executionId = execution.instanceId;
    wave.startedAt = new Date().toISOString();
    // Only ever set on a completed wave, but clear it defensively: a stale
    // completedAt on an executing wave would read as "finished before it
    // started".
    wave.completedAt = undefined;

    // Transition migration phase to executing if it was in planning
    if (migration.phase === 'planning') {
      migration.phase = 'executing';
    }

    const updates: Partial<Migration> = {
      wavePlan: migration.wavePlan,
      phase: migration.phase,
    };

    // Re-open the migration when the failed wave had already aggregated it to
    // `failed` (which happens as soon as every wave is terminal — always, for a
    // single-wave migration). Without this the re-run would start and then never
    // be recorded: `handleWaveExecutionEvent` skips any migration whose own
    // status is terminal, so neither completion nor failure of the new instance
    // would reach the wave.
    if (isRerun && migration.status === 'failed') {
      updates.status = 'running';
    }

    const updated = await migrationStore.update(input.migrationId, updates);

    // Emit a resource event for every resource in the started wave (executing
    // → in_progress), derived from the wave status set above.
    await registryIngest.emitWaveStatus(migration, wave);

    return { migration: updated };
  });

/**
 * Handle cancellation of a migration: validate preconditions, terminate running
 * executions, and mark executing waves as failed.
 */
async function handleCancellation(
  migration: Migration,
  statusReason: string | undefined,
): Promise<Partial<Migration>> {
  if (isTerminalMigrationStatus(migration.status)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Cannot cancel a migration that is not running (current status: ${migration.status})`,
    });
  }

  if (!statusReason) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'A reason is required when cancelling a migration',
    });
  }

  const updates: Partial<Migration> = {};

  // Terminate the assessment execution if it's running
  if (migration.assessmentExecutionId) {
    await orchestrator.terminateExecutionInstance(
      migration.assessmentExecutionId,
    );
  }

  // Terminate executing waves and mark all non-terminal waves as cancelled
  if (migration.wavePlan?.waves) {
    for (const wave of migration.wavePlan.waves) {
      if (wave.status === 'executing' && wave.executionId) {
        await orchestrator.terminateExecutionInstance(wave.executionId);
      }
      if (!isTerminalWaveStatus(wave.status)) {
        wave.status = 'cancelled';
        wave.completedAt = new Date().toISOString();
        // Emit a cancelled event for every resource in the wave.
        await registryIngest.emitWaveStatus(migration, wave);
      }
    }
    updates.wavePlan = migration.wavePlan;
  }

  // Mark all pending task tokens for this migration as cancelled
  const taskStore = orchestrator.getTaskStore();
  const pendingTasks = await taskStore.list({
    migrationId: migration.id,
    status: 'started',
  });
  for (const task of pendingTasks) {
    await taskStore.markCancelled(task.token).catch((err) => {
      console.warn(
        `[CancelMigration] Failed to cancel task token ${task.token}:`,
        err instanceof Error ? err.message : err,
      );
    });
  }

  return updates;
}

/**
 * Update a migration.
 *
 * Supports updating name, description, tags, status, and statusReason.
 * When status is changed to 'cancelled', all running workflow executions
 * are terminated and executing waves are marked as failed.
 */
export const updateMigration = publicProcedure
  .input(UpdateMigrationInputSchema)
  .output(z.object({ migration: MigrationSchema }))
  .mutation(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    const updates: Partial<Migration> = {};

    // Simple field updates
    if (input.name !== undefined) updates.name = input.name;
    if (input.description !== undefined)
      updates.description = input.description;
    if (input.tags !== undefined) updates.tags = input.tags;
    if (input.statusReason !== undefined)
      updates.statusReason = input.statusReason;
    if (input.appliedDashboardIds !== undefined)
      updates.appliedDashboardIds = input.appliedDashboardIds;

    // Status change with side effects
    if (input.status !== undefined && input.status !== migration.status) {
      if (input.status === 'cancelled') {
        // Persist cancelled status before terminating executions so event
        // handlers see the terminal status and bail out (avoids race condition).
        updates.status = input.status;
        await migrationStore.update(input.migrationId, updates);

        const cancellationUpdates = await handleCancellation(
          migration,
          input.statusReason,
        );
        Object.assign(updates, cancellationUpdates);
      } else {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Cannot manually change migration status to '${input.status}'`,
        });
      }
    }

    const updated = await migrationStore.update(input.migrationId, updates);
    return { migration: updated };
  });

/**
 * Delete a migration.
 *
 * Only migrations in a terminal state (completed, failed, cancelled) can be deleted.
 * This permanently removes the migration entity from disk.
 */
export const deleteMigration = publicProcedure
  .input(DeleteMigrationInputSchema)
  .output(z.object({ success: z.boolean() }))
  .mutation(async ({ input, ctx }) => {
    const migration = await requireAccessibleMigration(
      input.migrationId,
      ctx.authenticatedUser,
      ctx,
    );

    if (!isTerminalMigrationStatus(migration.status)) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Cannot delete a migration that is still running. Cancel it first.`,
      });
    }

    // Cascade: remove the assessment + wave execution instances this migration
    // spawned, so they don't orphan on disk.
    await orchestrator
      .deleteExecutionInstancesForMigration(input.migrationId)
      .catch((err) => {
        console.warn(
          `[DeleteMigration] Failed to delete execution instances for migration ${input.migrationId}:`,
          err instanceof Error ? err.message : err,
        );
      });

    // Cascade: remove the task files too; with the migration gone there is
    // nothing left to show them against.
    await orchestrator
      .getTaskStore()
      .deleteByMigration(input.migrationId)
      .catch((err) => {
        console.warn(
          `[DeleteMigration] Failed to delete task files for migration ${input.migrationId}:`,
          err instanceof Error ? err.message : err,
        );
      });

    // Cascade: remove this migration's roles, their grants and assignments, and
    // its custom permissions, so a deleted migration leaves no grants behind.
    try {
      const removed = getPermissionStore().deleteMigrationScope(
        input.migrationId,
      );
      if (removed > 0) {
        console.log(
          `[DeleteMigration] Removed ${removed} role(s) for migration ${input.migrationId}`,
        );
      }
    } catch (err) {
      console.warn(
        `[DeleteMigration] Failed to remove permission scope for migration ${input.migrationId}:`,
        err instanceof Error ? err.message : err,
      );
    }

    await migrationStore.delete(input.migrationId);
    return { success: true };
  });

// ─── Execution Procedures (existing, with backward-compat migration creation) ─

/**
 * Start a new workflow execution instance.
 * For backward compatibility, also creates a migration entity if one doesn't exist.
 */
export const startExecutionInstance = publicProcedure
  .input(StartExecutionInputSchema)
  .output(ExecutionInstanceApiSchema.extend({ migrationId: z.string().uuid() }))
  .mutation(async ({ input, ctx }) => {
    try {
      // Generate a migrationId and include it in the workflow input
      const migrationId = randomUUID();
      const workflowInput = { ...input.input, migrationId };

      const instance = await orchestrator.startWorkflow(
        input.workflowId,
        input.version,
        workflowInput ?? {},
        { name: input.name, tags: input.tags },
      );

      // Create a migration entity for backward compatibility
      const migration: Migration = {
        id: migrationId,
        name: input.name || `${input.workflowId} - ${new Date().toISOString()}`,
        description: input.description,
        tags: input.tags,
        workflowId: input.workflowId,
        workflowVersion: input.version,
        phase: 'assessment',
        status: 'running',
        assessmentExecutionId: instance.instanceId,
        entities: [],
        createdBy: ctx.authenticatedUser?.username,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await migrationStore
        .create(migration)
        .then(() => {
          // Same ownership seeding as createMigration (R3, R7): this path also
          // creates a migration, so it must not produce one without roles — nor
          // without the roles of the template the creator chose.
          seedMigrationRoles(migrationId, migration.createdBy, undefined, {
            applyRoleTemplate: true,
            roleTemplateId: input.roleTemplateId,
          });
        })
        .catch((err) => {
          console.warn(
            '[startExecutionInstance] Failed to create migration entity:',
            err instanceof Error ? err.message : err,
          );
        });

      return {
        ...(await withRunnableTaskTokens(
          mapInstanceToOutput(instance),
          ctx.authenticatedUser,
        )),
        migrationId,
      };
    } catch (error) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message:
          error instanceof Error ? error.message : 'Failed to start workflow',
      });
    }
  });

/** Get an execution instance by ID. */
export const getExecutionInstance = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'migrations_get',
      description:
        'Get a migration execution instance by its ID. Returns full execution details including items, status, and timing.',
    },
  })
  .input(GetExecutionInputSchema)
  .output(ExecutionInstanceApiSchema)
  .query(async ({ input, ctx }) => {
    await assertExecutionAccess(input.instanceId, ctx.authenticatedUser, ctx);

    try {
      const instance = await orchestrator.getExecutionInstance(
        input.instanceId,
      );
      return withRunnableTaskTokens(
        mapInstanceToOutput(instance),
        ctx.authenticatedUser,
      );
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Execution instance ${input.instanceId} not found`,
      });
    }
  });

/** List execution instances. */
export const listExecutionInstances = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'migrations_list',
      description:
        'List migration execution instances. Optionally filter by workflowId or status, with pagination support via limit and offset.',
    },
  })
  .input(ListExecutionsInputSchema)
  .output(ListExecutionsOutputSchema)
  .query(async ({ input, ctx }) => {
    const query: Record<string, unknown> = {};
    if (input.workflowId) query.name = input.workflowId;
    if (input.status) query.status = input.status;

    const allInstances = await orchestrator.listExecutionInstances(query);
    // Only top-level runs represent a migration; CallActivity child instances
    // (nested sub-workflow executions) are implementation details and must not
    // appear on the migration list.
    const topLevel = allInstances.filter((i) => !i.parentItemId);

    // Resolve every instance's owning migration from one store read, then drop
    // the ones this caller may not reach. Filtered before paginating so the page
    // is full and `total` counts only what the caller can see.
    const migrationByExecution = await migrationsByExecutionId();
    const instances = topLevel.filter((summary) => {
      const migration = migrationByExecution.get(summary.instanceId);
      // An instance owned by no migration cannot be attributed to anyone.
      if (!migration) return true;
      return canAccessMigration(
        migration,
        ctx.authenticatedUser,
        undefined,
        ctx,
      );
    });

    const offset = input.offset || 0;
    const limit = input.limit || 50;
    const paginatedInstances = instances.slice(offset, offset + limit);

    // Fetch workflow names for each unique workflowId using the workflow store
    const workflowIds = [
      ...new Set(paginatedInstances.map((i) => i.workflowId)),
    ];
    const workflowNames = new Map<string, string>();
    const workflowStore = orchestrator.getWorkflowStore();

    // Fetch workflow names in parallel
    await Promise.all(
      workflowIds.map(async (workflowId) => {
        try {
          const workflow = await workflowStore.getWorkflow(workflowId);
          if (workflow?.latestVersion?.name) {
            workflowNames.set(workflowId, workflow.latestVersion.name);
          }
        } catch {
          // Workflow may have been deleted, skip
        }
      }),
    );

    return {
      executions: paginatedInstances.map((summary) => ({
        ...mapSummaryToOutput(summary),
        workflowName: workflowNames.get(summary.workflowId),
        migrationId: migrationByExecution.get(summary.instanceId)?.id,
      })),
      total: instances.length,
    };
  });

/** Invoke a waiting item (user task, receive task) on an execution instance. */
export const invokeExecutionInstanceItem = publicProcedure
  .input(InvokeItemInputSchema)
  .output(ExecutionInstanceApiSchema)
  .mutation(async ({ input, ctx }) => {
    await assertExecutionAccess(input.instanceId, ctx.authenticatedUser, ctx);

    try {
      const instance = await orchestrator.invokeItem(
        input.instanceId,
        input.itemId,
        input.data || {},
      );

      return withRunnableTaskTokens(
        mapInstanceToOutput(instance),
        ctx.authenticatedUser,
      );
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Item ${input.itemId} not found in execution instance ${input.instanceId}`,
      });
    }
  });

/** Subscribe to execution state changes for a specific instance.
 *  Yields the full execution instance on each event, replacing the need for polling.
 */
export const subscribeExecutionState = publicProcedure
  .input(SubscribeExecutionInputSchema)
  .output(
    zAsyncIterable({
      yield: ExecutionInstanceApiSchema,
      tracked: false,
    }),
  )
  .subscription(async function* ({ input, signal, ctx }) {
    await assertExecutionAccess(input.instanceId, ctx.authenticatedUser, ctx);

    // Yield the initial state immediately
    const initial = await orchestrator.getExecutionInstance(input.instanceId);
    yield await withRunnableTaskTokens(
      mapInstanceToOutput(initial),
      ctx.authenticatedUser,
    );

    // If already in a terminal state, no need to subscribe further
    if (initial.status === 'end' || initial.status === 'terminated') {
      return;
    }

    // Then yield updated state on each event.
    for await (const _event of orchestrator.subscribeToInstance(
      input.instanceId,
      signal,
    )) {
      const instance = await orchestrator.getExecutionInstance(
        input.instanceId,
      );
      yield await withRunnableTaskTokens(
        mapInstanceToOutput(instance),
        ctx.authenticatedUser,
      );

      // Terminate once the persisted state is terminal
      if (instance.status === 'end' || instance.status === 'terminated') {
        return;
      }
    }
  });

/**
 * Get engine details for all engines referenced in an execution.
 */
export const getExecutionEngines = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'migrations_get_engines',
      description:
        'Get engine details (name and API port) for all engines referenced in a migration execution instance.',
    },
  })
  .input(z.object({ instanceId: z.string() }))
  .output(
    z.object({
      engines: z.array(
        z.object({
          /** Engine metadata name (e.g., 'mat-core') */
          name: z.string(),
          /** Current engine API port number, or null if engine is not running */
          apiPort: z.number().nullable(),
        }),
      ),
    }),
  )
  .query(async ({ input, ctx }) => {
    await assertExecutionAccess(input.instanceId, ctx.authenticatedUser, ctx);

    // Get the execution instance
    const instance = await orchestrator.getExecutionInstance(input.instanceId);

    // Collect unique engine names from items
    const engineNames = new Set<string>();
    for (const item of instance.items) {
      if (item.engineName) {
        engineNames.add(item.engineName);
      }
    }

    // Look up each engine by metadata name to get current API port
    const allEngines = await containerManager.getAllEnginesWithPortStatus();
    const engines = [...engineNames].map((name) => {
      const engine = allEngines.find((e) => e.engineMetadataName === name);
      const apiPort = engine?.portStatus?.api?.hostPort ?? null;
      return {
        name,
        apiPort,
      };
    });

    return { engines };
  });

/**
 * Callback for async tasks (send/receive).
 * Looks up the task token metadata from the store to get routing information.
 */
export const asyncTaskCallback = publicProcedure
  .input(EngineCallbackInputSchema)
  .output(ExecutionInstanceApiSchema)
  .mutation(async ({ input }) => {
    const { token, status, output, error } = input;

    const taskStore = orchestrator.getTaskStore();
    const metadata = await taskStore.get(token);

    if (!metadata) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task token ${token} not found`,
      });
    }

    if (metadata.type !== 'async') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Expected an async task for async task callback',
      });
    }

    if (!metadata.messageId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Task token metadata is missing messageId',
      });
    }

    const terminatedResponse = await getTerminatedCallbackResponse(
      metadata,
      token,
      'AsyncTaskCallback',
    );
    if (terminatedResponse) return terminatedResponse;

    console.log(
      `[AsyncTaskCallback] instanceId=${metadata.instanceId}, messageId=${metadata.messageId}, status=${status}`,
    );

    await recordWaveExclusions(metadata, output);

    let instance;
    if (status === 'failure') {
      await taskStore.markFailed(token, error?.message).catch(() => {});
      instance = await orchestrator.raiseMessageError(
        metadata.instanceId,
        metadata.messageId,
        error?.code || 'TASK_FAILED',
        error?.message || 'Task failed',
      );
    } else {
      await taskStore.markCompleted(token).catch(() => {});
      registryIngest.ingestStepInventory(metadata, output);
      instance = await orchestrator.deliverMessage(
        metadata.instanceId,
        metadata.messageId,
        output || {},
      );
    }

    console.log(
      `[AsyncTaskCallback] Workflow resumed, status: ${instance.status}`,
    );
    return mapInstanceToOutput(instance);
  });

/**
 * Callback for user tasks.
 * Looks up the task token metadata from the store to get routing information.
 */
export const userTaskCallback = publicProcedure
  .input(EngineCallbackInputSchema)
  .output(ExecutionInstanceApiSchema)
  .mutation(async ({ input }) => {
    const { token, status, output, error } = input;

    const taskStore = orchestrator.getTaskStore();
    const metadata = await taskStore.get(token);

    if (!metadata) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task token ${token} not found`,
      });
    }

    if (metadata.type !== 'user') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Expected a user task for user task callback',
      });
    }

    if (!metadata.itemId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Task token metadata is missing itemId',
      });
    }

    const terminatedResponse = await getTerminatedCallbackResponse(
      metadata,
      token,
      'UserTaskCallback',
    );
    if (terminatedResponse) return terminatedResponse;

    console.log(
      `[UserTaskCallback] instanceId=${metadata.instanceId}, itemId=${metadata.itemId}, status=${status}`,
    );

    if (status !== 'failure') await recordWaveMoves(metadata, output);
    await recordWaveExclusions(metadata, output);

    let instance;
    if (status === 'failure') {
      await taskStore.markFailed(token, error?.message).catch(() => {});
      instance = await orchestrator.raiseError(
        metadata.instanceId,
        metadata.itemId,
        error?.code || 'TASK_FAILED',
        error?.message || 'Task failed',
      );
    } else {
      await taskStore.markCompleted(token).catch(() => {});
      registryIngest.ingestStepInventory(metadata, output);
      instance = await orchestrator.invokeItem(
        metadata.instanceId,
        metadata.itemId,
        output || {},
      );
    }

    console.log(
      `[UserTaskCallback] Workflow resumed, status: ${instance.status}`,
    );
    return mapInstanceToOutput(instance);
  });

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Check if a task token has already been terminated (cancelled or failed).
 * Returns the current execution instance output if so, or null to continue processing.
 */
async function getTerminatedCallbackResponse(
  metadata: { status: string; instanceId: string },
  token: string,
  callbackName: string,
) {
  if (metadata.status === 'cancelled' || metadata.status === 'failed') {
    console.log(
      `[${callbackName}] Token ${token} already ${metadata.status}, discarding callback`,
    );
    const instance = await orchestrator.getExecutionInstance(
      metadata.instanceId,
    );
    return mapInstanceToOutput(instance);
  }
  return null;
}

/** Safely convert a Date or string to ISO string */
function toISOString(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  return value.toISOString();
}

/** Map orchestrator ExecutionInstance to tRPC output format */
function mapInstanceToOutput(instance: ExecutionInstance) {
  return {
    instanceId: instance.instanceId,
    name: instance.name,
    tags: instance.tags,
    workflowId: instance.workflowId,
    workflowVersion: instance.workflowVersion,
    status: instance.status as 'running' | 'wait' | 'end' | 'terminated',
    input: instance.input,
    output: instance.output,
    data: instance.data,
    items: instance.items.map(mapItemToOutput),
    startedAt: toISOString(instance.startedAt) || new Date().toISOString(),
    endedAt: toISOString(instance.endedAt),
  };
}

/** Map orchestrator ExecutionInstanceSummary to tRPC output format */
function mapSummaryToOutput(summary: ExecutionInstanceSummary) {
  return {
    instanceId: summary.instanceId,
    name: summary.name,
    tags: summary.tags,
    workflowId: summary.workflowId,
    workflowVersion: summary.workflowVersion,
    status: summary.status as 'running' | 'wait' | 'end' | 'terminated',
    startedAt: toISOString(summary.startedAt) || new Date().toISOString(),
    endedAt: toISOString(summary.endedAt),
  };
}

/**
 * Withhold the task tokens an execution's items carry from a caller who may not run them.
 *
 * The rule itself lives with the rest of engine-task authorization
 * (`redactUnrunnableTaskTokens`); this only binds it to the real task store.
 */
function withRunnableTaskTokens<T extends { items: { taskToken?: string }[] }>(
  instance: T,
  user: User | undefined,
): Promise<T> {
  const taskStore = orchestrator.getTaskStore();
  return redactUnrunnableTaskTokens(instance, user, {
    task: (token) => taskStore.get(token),
  });
}

/** Map orchestrator ExecutionItem to tRPC output format */
function mapItemToOutput(item: ExecutionItem) {
  return {
    id: item.id,
    elementId: item.elementId,
    name: item.name,
    type: item.type,
    status: item.status as
      | 'enter'
      | 'start'
      | 'wait'
      | 'end'
      | 'terminated'
      | 'error',
    startedAt: toISOString(item.startedAt),
    endedAt: toISOString(item.endedAt),
    input: item.input,
    output: item.output,
    error: item.error,
    taskToken: item.taskToken,
    engineName: item.engineName,
    extensionSlot: item.extensionSlot,
  };
}
