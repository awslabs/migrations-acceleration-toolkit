/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

// ─── Entity Schema ──────────────────────────────────────────────────────────

/**
 * An entity produced by the assessment workflow — an item to be migrated.
 * For database migrations: a database. For app migrations: an application.
 */
export const MigrationEntitySchema = z.object({
  /** Unique identifier for this entity (e.g., database identifier). */
  id: z.string(),
  /** Human-readable name. */
  name: z.string(),
  /** Optional arbitrary metadata from assessment. */
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type MigrationEntity = z.infer<typeof MigrationEntitySchema>;

// ─── Wave Schemas ───────────────────────────────────────────────────────────

export const WaveStatusSchema = z.enum([
  'planned',
  'executing',
  'completed',
  'failed',
  'skipped',
  'cancelled',
]);

export type WaveStatus = z.infer<typeof WaveStatusSchema>;

const TERMINAL_WAVE_STATUSES: Set<string> = new Set([
  'completed',
  'failed',
  'skipped',
  'cancelled',
]);

/** Returns true if the wave status is terminal (completed, failed, skipped, or cancelled). */
export function isTerminalWaveStatus(status: string): boolean {
  return TERMINAL_WAVE_STATUSES.has(status);
}

/**
 * A single wave in a migration's wave plan.
 */
export const WaveSchema = z.object({
  /** Platform-generated UUID. */
  id: z.string(),
  /** Human-readable wave name. */
  name: z.string(),
  /** Optional description of the wave's purpose or scope. */
  description: z.string().optional(),
  /** Ordinal position (1-based) for display ordering. */
  order: z.number().int().positive(),
  /** Entity IDs assigned to this wave. */
  entityIds: z.array(z.string()),
  /**
   * The wave's entities its engine has excluded, each with when it was
   * excluded, as last reported on a task callback. Their resources stay
   * `skipped` whatever the wave's status, and the board subtracts each from
   * the cards that started after it was excluded.
   */
  excludedEntities: z.record(z.string(), z.string()).optional(),
  /**
   * The wave's entities moved to another wave after it started, each with the
   * wave it went to and when. They stay in `entityIds`, because the running
   * instance was handed them, and are also in `excludedEntities`, because its
   * engine stops acting on them; their resources follow the wave they went to.
   */
  movedEntities: z
    .record(z.string(), z.object({ toWaveId: z.string(), movedAt: z.string() }))
    .optional(),
  /** Wave status. */
  status: WaveStatusSchema,
  /** Execution workflow instance ID (set when wave starts). */
  executionId: z.string().optional(),
  /** Wave-specific configuration. */
  config: z.record(z.string(), z.unknown()).optional(),
  /** Timestamps. */
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
});

export type Wave = z.infer<typeof WaveSchema>;

/**
 * The complete wave plan for a migration.
 */
export const WavePlanSchema = z.object({
  /** Default wave workflow reference (workflowId:version). */
  defaultWaveWorkflowRef: z.string().optional(),
  /** Ordered list of waves. */
  waves: z.array(WaveSchema),
  /** Last modification timestamp. */
  updatedAt: z.string(),
});

export type WavePlan = z.infer<typeof WavePlanSchema>;

// ─── Migration Schema ───────────────────────────────────────────────────────

/** Which lifecycle phase the migration is currently in. */
export const MigrationPhaseSchema = z.enum([
  'assessment',
  'planning',
  'executing',
]);

export type MigrationPhase = z.infer<typeof MigrationPhaseSchema>;

/** Aggregate completion status of the migration. */
export const MigrationStatusSchema = z.enum([
  'running',
  'completed',
  'failed',
  'cancelled',
]);

export type MigrationStatus = z.infer<typeof MigrationStatusSchema>;

const TERMINAL_MIGRATION_STATUSES: Set<string> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

/** Returns true if the migration status is terminal (completed, failed, or cancelled). */
export function isTerminalMigrationStatus(status: string): boolean {
  return TERMINAL_MIGRATION_STATUSES.has(status);
}

/**
 * A migration is a first-class platform entity that groups workflow executions.
 * Its ID is a platform-generated UUID, separate from any execution instance ID.
 */
export const MigrationSchema = z.object({
  /** Platform-generated UUID. NOT an execution instance ID. */
  id: z.string(),
  /** Human-readable name. */
  name: z.string(),
  /** Optional description of the migration's purpose or scope. */
  description: z.string().optional(),
  /** Optional tags for categorisation. */
  tags: z.array(z.string()).optional(),
  /** Engine name that owns this migration. */
  engineName: z.string().optional(),
  /** Workflow ID (for standard workflows) or workflow pair ID (for migration-workflows). */
  workflowId: z.string(),
  /** Workflow version. */
  workflowVersion: z.string(),
  /** Which lifecycle phase the migration is in. */
  phase: MigrationPhaseSchema,
  /** Aggregate completion status. */
  status: MigrationStatusSchema,
  /** Assessment (or primary) workflow execution instance ID. */
  assessmentExecutionId: z.string().optional(),
  /** Entities produced by the assessment workflow (the items being migrated). */
  entities: z.array(MigrationEntitySchema),
  /** Wave plan (undefined until waves are planned). */
  wavePlan: WavePlanSchema.optional(),
  /** Draft wave plan proposed by the AI agent, pending user confirmation. */
  draftWavePlan: WavePlanSchema.optional(),
  /** Shared context passed to all execution workflows (populated from assessment output). */
  sharedContext: z.record(z.string(), z.unknown()).optional(),
  /** Human-readable reason for current status (e.g., cancellation reason, failure details). */
  statusReason: z.string().optional(),
  /**
   * Saved dashboards applied to this migration, held by id rather than copied so
   * an edit to the dashboard shows here immediately. An id whose dashboard has
   * since been deleted is ignored when rendering.
   */
  appliedDashboardIds: z.array(z.string()).optional(),
  /**
   * Username of the user who created the migration, captured from the
   * authenticated request. Absent on migrations created before this was
   * recorded, and on AWS requests that carry no identity.
   */
  createdBy: z.string().optional(),
  /** Timestamps. */
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Migration = z.infer<typeof MigrationSchema>;

// ─── API Input/Output Schemas ───────────────────────────────────────────────

export const CreateMigrationInputSchema = z.object({
  /** Human-readable name for this migration. */
  name: z.string(),
  /** Optional description of the migration's purpose or scope. */
  description: z.string().optional(),
  /** Optional tags for categorisation. */
  tags: z.array(z.string()).optional(),
  /** Workflow ID to use. */
  workflowId: z.string(),
  /** Workflow version. */
  version: z.string(),
  /** Optional input data for the workflow. */
  input: z.record(z.string(), z.unknown()).optional(),
  /**
   * Which migration role template to seed this migration's roles from. Omitted
   * means the default template; if there is none, the migration gets its
   * code-owned roles only.
   */
  roleTemplateId: z.string().min(1).optional(),
});

export type CreateMigrationInput = z.infer<typeof CreateMigrationInputSchema>;

export const GetMigrationInputSchema = z.object({
  migrationId: z.string(),
});

export type GetMigrationInput = z.infer<typeof GetMigrationInputSchema>;

export const ListMigrationsInputSchema = z.object({
  status: MigrationStatusSchema.optional(),
  limit: z.number().int().positive().max(100).optional(),
  offset: z.number().int().nonnegative().optional(),
});

export type ListMigrationsInput = z.infer<typeof ListMigrationsInputSchema>;

export const StartWaveInputSchema = z.object({
  migrationId: z.string(),
  waveId: z.string(),
});

export type StartWaveInput = z.infer<typeof StartWaveInputSchema>;

export const PlanWavesInputSchema = z.object({
  migrationId: z.string(),
  waves: z.array(
    z.object({
      /** Existing wave ID (required for started waves to preserve their state). */
      id: z.string().optional(),
      name: z.string(),
      /** Optional description of the wave's purpose or scope. */
      description: z.string().optional(),
      order: z.number().int().positive(),
      entityIds: z.array(z.string()),
      config: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

export type PlanWavesInput = z.infer<typeof PlanWavesInputSchema>;

export const UpdateMigrationInputSchema = z.object({
  migrationId: z.string(),
  /** Update the migration name. */
  name: z.string().optional(),
  /** Update the migration description. An empty string clears it. */
  description: z.string().optional(),
  /** Update the migration tags. */
  tags: z.array(z.string()).optional(),
  /** Update the migration status. Changing to 'cancelled' will terminate running workflows. */
  status: MigrationStatusSchema.optional(),
  /** Human-readable reason for the status change (required when cancelling). */
  statusReason: z.string().optional(),
  /** Replace the set of saved dashboards applied to this migration. */
  appliedDashboardIds: z.array(z.string()).optional(),
});

export type UpdateMigrationInput = z.infer<typeof UpdateMigrationInputSchema>;

export const DeleteMigrationInputSchema = z.object({
  migrationId: z.string(),
});

export type DeleteMigrationInput = z.infer<typeof DeleteMigrationInputSchema>;
