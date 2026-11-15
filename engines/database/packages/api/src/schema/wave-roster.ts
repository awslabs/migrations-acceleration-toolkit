/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { ExecutionModeSchema } from './execution-settings.js';

/**
 * The wave roster: which databases a wave's execution tasks still act on, and
 * how far each one has got. Every task of the wave reads it, so "leave out the
 * database that failed or was excluded" is decided here, whichever databases
 * the workflow hands the task.
 */

/** One database's result for one task (keyed by the task's prefix). */
export const RosterStepResultSchema = z.object({
  status: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
  attempts: z.number().int().min(0),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
  progress: z.number().min(0).max(100).optional(),
  message: z.string().optional(),
  errorCode: z.string().optional(),
  /** The database's import had started (Oracle's A2), so a retry needs what
   * it wrote dropped first. */
  importStarted: z.boolean().optional(),
  /** It failed, and the operator went on without it at the User Task in
   * front of it. Recorded as succeeded so the tasks after it run. */
  waived: z.boolean().optional(),
  /** This database's output of the task. */
  output: z.record(z.string(), z.unknown()).optional(),
});
export type IRosterStepResult = z.TypeOf<typeof RosterStepResultSchema>;

export const RosterEntitySchema = z.object({
  dbIdentifier: z.string(),
  /** Its path through the engine's workflow (execution-route.ts IExecutionRoute). */
  path: z.string(),
  /** The mode this database runs in on the wave, from the execution
   * settings. The tasks themselves read the settings; this copy is what the
   * re-run choices and the Source host summary go by. It stays in step with
   * the settings: a re-run that continues refuses a changed mode, Start over
   * makes the entry again, and one no task has run for yet takes the current
   * mode (ensureWaveRoster). */
  mode: ExecutionModeSchema,
  sourceHost: z.string().optional(),
  state: z.enum(['active', 'excluded']),
  excludedAt: z.string().optional(),
  excludedBy: z.string().optional(),
  excludedReason: z.string().optional(),
  /** Excluded because Data Migration Settings moved it to another wave. The
   * tasks that read the wave's databases from its fixed `entityIds` rather
   * than the roster (Generate IaC, Deploy infrastructure) leave it out. */
  movedOut: z.boolean().optional(),
  steps: z.record(z.string(), RosterStepResultSchema),
});
export type IRosterEntity = z.TypeOf<typeof RosterEntitySchema>;

export const WaveRosterSchema = z.object({
  migrationId: z.string(),
  waveId: z.string(),
  createdAt: z.string(),
  entities: z.record(z.string(), RosterEntitySchema),
});
export type IWaveRoster = z.TypeOf<typeof WaveRosterSchema>;
