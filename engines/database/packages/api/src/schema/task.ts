/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';

// ─── What the MAT platform sends a task ──────────────────────────────────────

/** Sent with every user and async task, next to the task's own `input`. */
export const TaskEnvelopeSchema = z.object({
  token: z.string().describe('Unique token identifying this task instance'),
  callback: z
    .string()
    .url()
    .describe('Callback URL to call when task completes'),
  migrationId: z
    .string()
    .uuid()
    .describe('Migration ID provided by the MAT platform'),
});

export const TaskActivityIdSchema = z
  .string()
  .optional()
  .describe(
    'Fully-qualified BPMN activity path used to scope inventory to the invoking sub-workflow',
  );

export const TaskWaveIdSchema = z
  .string()
  .optional()
  .describe('Wave ID for wave-scoped execution tracking');

export const TaskEntityIdsSchema = z
  .array(z.string())
  .optional()
  .describe(
    'Entity ids (dbIdentifier) this task instance is for, supplied by the execution workflow from its wave $input.entities',
  );

// ─── What a task stores under its token ──────────────────────────────────────

export const TaskStateSchema = z.object({
  migrationId: z.string(),
  callback: z.string(),
  createdAt: z.string(),
});

export const UserTaskStateSchema = TaskStateSchema.extend({
  status: z.enum(['pending', 'completed']),
});

/** Kept by a task of an execution workflow: its wave and the wave's databases. */
export const WaveTaskStateSchema = z.object({
  waveId: TaskWaveIdSchema,
  entityIds: TaskEntityIdsSchema,
});

export const AsyncTaskStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
]);

export const TaskProgressSchema = z.number().min(0).max(100);

export const AsyncTaskStateSchema = TaskStateSchema.extend({
  status: AsyncTaskStatusSchema,
  progress: TaskProgressSchema.optional(),
  completedAt: z.string().optional(),
  message: z.string().optional(),
});

// ─── Procedures on one task, found by its token ──────────────────────────────

export const TaskTokenInputSchema = z.object({
  token: z.string().describe('Unique token identifying the task instance'),
});
