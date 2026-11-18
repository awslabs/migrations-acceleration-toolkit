/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import { EditedInventoryRecordSchema } from './sqlserver-inventory.js';
import {
  TaskActivityIdSchema,
  TaskEnvelopeSchema,
  TaskStateSchema,
  TaskTokenInputSchema,
} from './task.js';

/**
 * Schema for the reviewAssessment user task input.
 * This task is entered after a successful assessment (no failures).
 * It displays the full inventory with assessment results and allows
 * the user to review, edit, and either proceed to IaC generation
 * or request re-assessment if inventory was modified.
 */
export const ReviewAssessmentInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({}).describe('No input parameters required'),
  activityId: TaskActivityIdSchema,
});

export type IReviewAssessmentInput = z.TypeOf<
  typeof ReviewAssessmentInputSchema
>;

/**
 * Schema for the reviewAssessment user task output (sent to callback).
 * Reports whether inventory was edited so the workflow can decide
 * whether to loop back to assessment or proceed to generate IaC.
 */
export const ReviewAssessmentOutputSchema = z.object({
  inventoryRevisionId: z
    .string()
    .uuid()
    .describe('The submitted inventory revision ID'),
  inventoryEdited: z
    .boolean()
    .describe(
      'Whether the inventory input fields were edited. If true, workflow should re-assess.',
    ),
  entities: z
    .array(
      z.object({
        id: z.string().describe('Unique identifier for the entity'),
        name: z.string().describe('Human-readable name for the entity'),
        metadata: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Additional metadata about the entity'),
      }),
    )
    .describe(
      'Entities extracted from the assessed inventory. Used by migration-workflow to populate waves.',
    ),
});

export type IReviewAssessmentOutput = z.TypeOf<
  typeof ReviewAssessmentOutputSchema
>;

/**
 * Stored state for a reviewAssessment task.
 */
export const ReviewAssessmentTaskStateSchema = TaskStateSchema.extend({
  activityId: z.string().optional(),
  status: z.enum(['pending', 'generating_report', 'ready', 'completed']),
  /** Current working revision ID */
  currentRevisionId: z.string().optional(),
  /** The revision ID at the time the task was created (used to detect inventory edits) */
  originalRevisionId: z.string().optional(),
  /** Whether the recommendation report has been generated */
  reportGenerated: z.boolean().optional(),
  /**
   * The inventory revision the report on disk was rendered from.
   *
   * This is what makes a report's freshness a persisted fact rather than an
   * in-memory one: a generation is stale exactly when this no longer equals
   * `currentRevisionId`, which survives a failed write, a restart and any
   * number of overlapping regenerations.
   */
  reportRevisionId: z.string().optional(),
  /**
   * The databases excluded from the migration at the time the report was
   * rendered, sorted.
   *
   * The review screen needs to know whether the report covers the user's
   * current include/exclude choices, and the revision id alone cannot answer
   * that: EVERY record edit saves a new revision, while only an inclusion
   * change regenerates the report. Comparing revisions therefore flags a
   * report as out of date after an edit that could not have changed it, with
   * nothing on the screen able to clear it. Comparing the inclusion sets
   * answers the question that was actually asked.
   */
  reportExcludedDbIdentifiers: z.array(z.string()).optional(),
  /** Submitted revision ID (set on completion) */
  submittedRevisionId: z.string().optional(),
  /** Whether inventory input fields were edited */
  inventoryEdited: z.boolean().optional(),
});

export type IReviewAssessmentTaskState = z.TypeOf<
  typeof ReviewAssessmentTaskStateSchema
>;

/**
 * Schema for updating a single inventory record during review.
 */
export const UpdateReviewAssessmentRecordInputSchema =
  TaskTokenInputSchema.extend({
    recordIndex: z
      .number()
      .int()
      .min(0)
      .describe('Index of the record to update'),
    record: EditedInventoryRecordSchema.describe('Updated record data'),
    /** Which section was edited: 'inventory' or 'assessment_output' */
    editSection: z
      .enum(['inventory', 'assessment_output'])
      .describe(
        'Which section was edited. inventory edits trigger re-assessment, assessment_output edits do not.',
      ),
    comment: z.string().min(1).describe('Comment describing the edit'),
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
export const SubmitReviewAssessmentOutputSchema = z.object({
  status: z.string(),
  inventoryRevisionId: z.string(),
  inventoryEdited: z.boolean(),
});

/**
 * Schema for the recommendation report output.
 */
export const ReviewAssessmentReportOutputSchema = z.object({
  markdown: z
    .string()
    .describe('The recommendation report content in Markdown format'),
});

/**
 * Schema for building an AWS Pricing Calculator estimate for one record.
 */
export const GetPricingCalculatorEstimateInputSchema =
  TaskTokenInputSchema.extend({
    recordIndex: z
      .number()
      .int()
      .min(0)
      .describe('Index of the record in the current revision to build for'),
  });

/**
 * Output of the AWS Pricing Calculator estimate query. `estimate` is the JSON
 * document the browser POSTs to the calculator's `saveAs` endpoint; `slug` is the
 * calculator config-route slug used for the manual-entry fallback. `estimate` is
 * `null` when the record has no usable recommendation. The estimate document
 * shape is the calculator's own (undocumented) schema, so it is left as a passthrough
 * object rather than fully typed here.
 */
export const GetPricingCalculatorEstimateOutputSchema = z.object({
  estimate: z
    .record(z.string(), z.unknown())
    .nullable()
    .describe('Calculator estimate document to POST, or null if unavailable'),
  slug: z
    .string()
    .describe('Calculator config-route slug for the manual-entry fallback'),
  saveAsEndpoint: z
    .string()
    .describe(
      "The calculator's saveAs endpoint (resolved from its runtime config, with a fallback) for the browser to POST to",
    ),
});
