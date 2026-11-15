/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { ExecutionModeSchema } from './execution-settings.js';
import { RosterStepResultSchema } from './wave-roster.js';
import { SourceEngineSchema } from './source-engine.js';
import {
  DataValidationOutputSchema,
  SourceHostSummarySchema,
} from './oracle-execution-tasks.js';
import {
  AsyncTaskStateSchema,
  TaskEntityIdsSchema,
  TaskEnvelopeSchema,
  TaskTokenInputSchema,
  TaskWaveIdSchema,
  UserTaskStateSchema,
  WaveTaskStateSchema,
} from './task.js';

/**
 * Shared schemas for the execution workflows' tasks. Each User Task (the DBA's
 * step) and Async Task (MAT's step) is an instance of these shapes, built by
 * `execution-user-tasks.ts` and `execution-async-tasks.ts`.
 */

// ─── User Task (DBA-executed) ────────────────────────────────────────────────

/** What the operator decides for one database on a User Task: carry on
 * (`completed`), run the Async Task that failed for it again (`retry`), or take
 * it off the wave for good (`excluded`). */
export const UserTaskEntityResultSchema = z.enum([
  'completed',
  'retry',
  'excluded',
  /** Export and import this database again: UA3 (03 §2.4), and UB1 after a
   * failed AB3, for a newer SCN. */
  'refresh',
  /** UQ7 after a failed AQ7: go on without its readiness report. */
  'waive',
]);
export type IUserTaskEntityResult = z.TypeOf<typeof UserTaskEntityResultSchema>;

/** One database's row on a User Task, read from the wave roster. */
export const UserTaskEntityViewSchema = z.object({
  dbIdentifier: z.string(),
  /** The engine whose route the task follows. */
  engine: SourceEngineSchema,
  path: z.string(),
  mode: ExecutionModeSchema,
  state: z.enum(['active', 'excluded']),
  /** Whether this task is for the database now. */
  applies: z.boolean(),
  /** Why it is not, when it is not. */
  reason: z.enum(['excluded', 'not-on-path', 'not-due']).optional(),
  /** Set when the Async Task this one stands in front of failed for it. */
  retrying: z
    .object({
      step: z.string(),
      message: z.string().optional(),
      importStarted: z.boolean().optional(),
    })
    .optional(),
  excludedBy: z.string().optional(),
  excludedReason: z.string().optional(),
  /** The Target holds its data already, so taking it off the wave now leaves
   * that behind. */
  targetLoaded: z.boolean().optional(),
  /** Its change sync was started and not yet stopped. */
  syncRunning: z.boolean().optional(),
  /** What can be decided for it, when this task applies. */
  choices: z.array(UserTaskEntityResultSchema).optional(),
  /** What was submitted for it, once the task is completed. */
  result: UserTaskEntityResultSchema.optional(),
  /** Its last "Compare source and target data" result, on the task that
   * decides on cutover from it (UA3). */
  validation: DataValidationOutputSchema.optional(),
});
export type IUserTaskEntityView = z.TypeOf<typeof UserTaskEntityViewSchema>;

export const ExecutionUserTaskInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({
    entityIds: TaskEntityIdsSchema,
    failure: z
      .string()
      .optional()
      .describe(
        'Why the step this User Task leads back to failed, when the workflow returned here after a failure',
      ),
    retriedStep: z
      .string()
      .optional()
      .describe('The step this User Task runs again, for a retry task'),
  }),
  waveId: TaskWaveIdSchema,
});
export type IExecutionUserTaskInput = z.TypeOf<
  typeof ExecutionUserTaskInputSchema
>;

export const ExecutionUserTaskStateSchema = UserTaskStateSchema.extend({
  ...WaveTaskStateSchema.shape,
  failure: z.string().optional(),
  retriedStep: z.string().optional(),
  proceededAt: z.string().optional(),
  /** Every database of the wave, keyed by entity id. Absent before the wave
   * has a roster (single-database callers from before waves held several). */
  entities: z.record(z.string(), UserTaskEntityViewSchema).optional(),
  /** UA1 / UB1 only, while pending: the Source hosts of the next A1. */
  sourceHosts: z.array(SourceHostSummarySchema).optional(),
  /** Those of `entityIds` the inventory has no record of, which the roster
   * cannot hold, so the task waits for the operator rather than go on. */
  entityIdsNotInInventory: z.array(z.string()).optional(),
  /** No database needed the task when it started, so the engine completed it
   * itself rather than wait on a page with nothing to decide. */
  autoProceeded: z.boolean().optional(),
});
export type IExecutionUserTaskState = z.TypeOf<
  typeof ExecutionUserTaskStateSchema
>;

export const GetExecutionUserTaskGuidanceOutputSchema = z.object({
  markdown: z.string(),
});

export const ProceedExecutionUserTaskInputSchema = TaskTokenInputSchema.extend({
  /**
   * Gateway decision for User Tasks that drive a branch. Absent for User Tasks
   * with no downstream gateway.
   */
  decision: z.boolean().optional(),
  /**
   * The operator's decision for each database this task is for, keyed by
   * entity id. Every one of them needs a result — the wave moves on together.
   * Absent means `completed` for all of them.
   */
  entities: z
    .record(
      z.string(),
      z.object({
        result: UserTaskEntityResultSchema,
        /** Why the database is excluded; kept on the roster. */
        excludedReason: z.string().optional(),
      }),
    )
    .optional(),
});
export type IProceedExecutionUserTaskInput = z.TypeOf<
  typeof ProceedExecutionUserTaskInputSchema
>;
export const ProceedExecutionUserTaskOutputSchema = z.object({
  success: z.boolean(),
  proceededAt: z.string(),
  decision: z.boolean().optional(),
  entities: z
    .record(z.string(), z.object({ result: UserTaskEntityResultSchema }))
    .optional(),
  /** Every database on the wave is now excluded, so the wave ended as
   * `failed` instead of moving on. */
  waveEnded: z.boolean().optional(),
});

// ─── Async Task (MAT-executed) ───────────────────────────────────────────────

export const ExecutionAsyncTaskInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({
    entityIds: TaskEntityIdsSchema,
    maxConcurrentEntities: z
      .number()
      .int()
      .positive()
      .nullish()
      .describe(
        "How many of the wave's databases this task works on at once, from the wave's config. Absent or null means the task's own limit, or 5 for a task that sets none (DEFAULT_MAX_CONCURRENT_ENTITIES in execution-async-tasks.ts); a task that runs until it is stopped works on them all at once. The Source hosts are protected separately, per host.",
      ),
  }),
  waveId: TaskWaveIdSchema,
});
export type IExecutionAsyncTaskInput = z.TypeOf<
  typeof ExecutionAsyncTaskInputSchema
>;

export const ExecutionAsyncTaskStateSchema = AsyncTaskStateSchema.extend({
  ...WaveTaskStateSchema.shape,
  /** The wave's limit on how many databases run at once, when it sets one. */
  maxConcurrentEntities: z.number().int().positive().optional(),
  errorCode: z.string().optional(),
  /** The engine process running the task, while it runs. */
  ownerBootId: z.string().optional(),
  /** When that process last said it was still running the task. */
  heartbeatAt: z.string().optional(),
  /** Set once the DataPump import has started, which cannot simply be run
   * again: after a failure the DBA drops the schemas on the target first.
   * With several databases this is true when any of them started; which ones
   * did is in `entities`. */
  importStarted: z.boolean().optional(),
  /** Each database's result for this task, keyed by entity id. The top-level
   * `status` / `message` / `importStarted` summarise these. */
  entities: z.record(z.string(), RosterStepResultSchema).optional(),
});
export type IExecutionAsyncTaskState = z.TypeOf<
  typeof ExecutionAsyncTaskStateSchema
>;

/** Target DB master credentials secret shape (always present). */
export const TargetDbSecretSchema = z.object({
  username: z.string(),
  password: z.string(),
});
export type ITargetDbSecret = z.TypeOf<typeof TargetDbSecretSchema>;
