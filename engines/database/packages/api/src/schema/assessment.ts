/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  AsyncTaskStateSchema,
  AsyncTaskStatusSchema,
  TaskActivityIdSchema,
  TaskEnvelopeSchema,
  TaskProgressSchema,
} from './task.js';

/**
 * Schema for the assessment async task input.
 * Per MAT spec, async tasks receive input, token, callback, activityId, and migrationId
 * in the request body. `activityId` is the fully-qualified BPMN path used to scope
 * inventory reads/writes to the invoking sub-workflow.
 */
export const AssessmentInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({}),
  activityId: TaskActivityIdSchema,
});

export type IAssessmentInput = z.TypeOf<typeof AssessmentInputSchema>;

/**
 * Schema for the assessment async task output (sent to callback).
 * failureCount is a map of failure reason codes to their counts,
 * e.g. { "too_many_tables": 3, "way_too_many_tables": 1 }
 */
export const AssessmentOutputSchema = z.object({
  inventoryRevisionId: z
    .string()
    .uuid()
    .describe('The inventory revision ID with assessment results'),
  totalRecords: z.number().int().describe('Total number of records assessed'),
  successCount: z.number().int().describe('Number of records that passed'),
  failureCountTotal: z
    .number()
    .int()
    .describe('Total number of records that failed'),
  failureCount: z
    .record(z.string(), z.number().int())
    .describe(
      'Map of failure reason codes to their counts, e.g. { "too_many_tables": 3, "way_too_many_tables": 1 }',
    ),
});

export type IAssessmentOutput = z.TypeOf<typeof AssessmentOutputSchema>;

/**
 * Stored state for an assessment task.
 */
export const AssessmentTaskStateSchema = AsyncTaskStateSchema.omit({
  message: true,
}).extend({
  activityId: z.string().optional(),
  inventoryRevisionId: z.string().optional(),
  totalRecords: z.number().optional(),
  successCount: z.number().optional(),
  failureCountTotal: z.number().optional(),
  failureCount: z.record(z.string(), z.number().int()).optional(),
});

export type IAssessmentTaskState = z.TypeOf<typeof AssessmentTaskStateSchema>;

/**
 * Schema for each progress update yielded by the subscription.
 */
export const AssessmentProgressUpdateSchema = z.object({
  status: AsyncTaskStatusSchema,
  progress: TaskProgressSchema,
  totalRecords: z.number().optional(),
  successCount: z.number().optional(),
  failureCountTotal: z.number().optional(),
  failureCount: z.record(z.string(), z.number().int()).optional(),
  inventoryRevisionId: z.string().optional(),
});

export type IAssessmentProgressUpdate = z.TypeOf<
  typeof AssessmentProgressUpdateSchema
>;
