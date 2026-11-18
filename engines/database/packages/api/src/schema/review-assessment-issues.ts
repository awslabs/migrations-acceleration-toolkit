/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { InventoryRecordSchema } from './inventory.js';
import { EditedInventoryRecordSchema } from './sqlserver-inventory.js';
import {
  TaskActivityIdSchema,
  TaskEnvelopeSchema,
  TaskTokenInputSchema,
  UserTaskStateSchema,
} from './task.js';

/**
 * Schema for the reviewAssessmentIssues user task input.
 * Per MAT spec, user tasks receive input, token, callback, and migrationId in the request body.
 * Optional status and statusReason filters control which records are shown for review.
 */
export const ReviewAssessmentIssuesInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({
    status: z
      .string()
      .optional()
      .describe(
        'Optional filter: only show records with this assessment status (e.g. "failure")',
      ),
    statusReason: z
      .string()
      .optional()
      .describe(
        'Optional filter: only show records with this assessment status reason (human-readable message)',
      ),
    assessmentErrorCode: z
      .string()
      .optional()
      .describe(
        'Optional filter: regex pattern matched against assessmentErrorCode (e.g. "^VERSION_UPGRADE_" to match all version upgrade errors, or "^(VERSION_UPGRADE_|EDITION_DOWNGRADE_)" to match multiple categories)',
      ),
  }),
  activityId: TaskActivityIdSchema,
});

export type IReviewAssessmentIssuesInput = z.TypeOf<
  typeof ReviewAssessmentIssuesInputSchema
>;

/**
 * Schema for the reviewAssessmentIssues user task output (sent to callback on submit).
 */
export const ReviewAssessmentIssuesOutputSchema = z.object({
  inventoryRevisionId: z
    .string()
    .uuid()
    .describe('The submitted inventory revision ID after review edits'),
  recordCount: z.number().int().describe('Total number of records in revision'),
});

export type IReviewAssessmentIssuesOutput = z.TypeOf<
  typeof ReviewAssessmentIssuesOutputSchema
>;

/**
 * Stored state for a reviewAssessmentIssues task.
 */
export const ReviewAssessmentIssuesTaskStateSchema = UserTaskStateSchema.extend(
  {
    activityId: z.string().optional(),
    /** Optional filter: only show records with this assessment status */
    filterStatus: z.string().optional(),
    /** Optional filter: only show records with this assessment status reason */
    filterStatusReason: z.string().optional(),
    /** Optional filter: regex pattern matched against assessmentErrorCode */
    filterAssessmentErrorCode: z.string().optional(),
    /** Current working revision ID */
    currentRevisionId: z.string().optional(),
    /** Submitted revision ID (set on completion) */
    submittedRevisionId: z.string().optional(),
  },
);

export type IReviewAssessmentIssuesTaskState = z.TypeOf<
  typeof ReviewAssessmentIssuesTaskStateSchema
>;

/**
 * Output schema for the inventory endpoint.
 * Returns both the filtered records (items to resolve) and the remaining records (other results).
 */
export const ReviewAssessmentIssuesInventoryOutputSchema = z.object({
  migrationId: z.string(),
  revisionId: z.string(),
  fileName: z.string().optional(),
  uploadedAt: z.string().optional(),
  itemsToResolve: z
    .array(InventoryRecordSchema)
    .describe(
      'Records matching the filter criteria — databases with assessment issues that must be remediated',
    ),
  otherResults: z
    .array(InventoryRecordSchema)
    .describe(
      'Records NOT matching the filter — other databases for context (read-only)',
    ),
});

export type IReviewAssessmentIssuesInventoryOutput = z.TypeOf<
  typeof ReviewAssessmentIssuesInventoryOutputSchema
>;

/**
 * Schema for updating a single inventory record during review.
 */
export const UpdateReviewAssessmentIssuesRecordInputSchema =
  TaskTokenInputSchema.extend({
    recordIndex: z
      .number()
      .int()
      .min(0)
      .describe('Index of the record to update (in the full unfiltered list)'),
    record: EditedInventoryRecordSchema.describe('Updated record data'),
    comment: z.string().min(1).describe('Mandatory edit comment'),
    resolvedField: z
      .string()
      .optional()
      .describe(
        'When set, forces a revision history entry for this field even if the value is unchanged (used for conflict resolution)',
      ),
  });

/**
 * Schema for submit response.
 */
export const SubmitReviewAssessmentIssuesOutputSchema = z.object({
  status: z.string(),
  inventoryRevisionId: z.string(),
});
