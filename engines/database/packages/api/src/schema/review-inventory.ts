/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { z } from 'zod';
import {
  TaskActivityIdSchema,
  TaskEnvelopeSchema,
  TaskStateSchema,
  TaskTokenInputSchema,
} from './task.js';

/**
 * Schema for the review-inventory user task input.
 * Per MAT spec, user tasks receive input, token, callback, activityId, and migrationId
 * in the request body. `activityId` is the fully-qualified BPMN path used to scope
 * inventory to the invoking sub-workflow so sibling sub-workflows don't collide.
 * Only migrationId is required — the latest revision is resolved from the
 * activity's scope automatically.
 */
export const ReviewInventoryInputSchema = TaskEnvelopeSchema.extend({
  input: z.object({}),
  activityId: TaskActivityIdSchema,
});

export type IReviewInventoryInput = z.TypeOf<typeof ReviewInventoryInputSchema>;

/**
 * Schema for the review-inventory user task output (sent to callback on approval).
 */
export const ReviewInventoryOutputSchema = z.object({
  approved: z.boolean().describe('Whether the inventory was approved'),
  message: z.string().describe('Approval or rejection message from the user'),
  decidedAt: z.string().describe('ISO timestamp when the decision was made'),
  inventoryRevisionId: z
    .string()
    .uuid()
    .describe('The reviewed inventory revision ID'),
});

export type IReviewInventoryOutput = z.TypeOf<
  typeof ReviewInventoryOutputSchema
>;

/**
 * Stored state for a review-inventory task.
 */
export const ReviewInventoryTaskStateSchema = TaskStateSchema.extend({
  activityId: z.string().optional(),
  inventoryRevisionId: z.string(),
  status: z.enum(['pending', 'approved', 'rejected']),
  message: z.string().optional(),
  decidedAt: z.string().optional(),
});

export type IReviewInventoryTaskState = z.TypeOf<
  typeof ReviewInventoryTaskStateSchema
>;

/**
 * Schema for submitting a review decision.
 */
export const SubmitReviewInventoryInputSchema = TaskTokenInputSchema.extend({
  approved: z.boolean().describe('Whether the inventory is approved'),
  message: z.string().describe('Approval or rejection message'),
});

/**
 * Schema for submit review response.
 */
export const SubmitReviewInventoryOutputSchema = z.object({
  status: z.string(),
});

/**
 * Schema for getting inventory data by revision ID directly (not by task token).
 * Allows viewing previous revisions across different task tokens.
 */
export const GetInventoryByRevisionInputSchema = z.object({
  migrationId: z.string().describe('Migration ID'),
  revisionId: z.string().describe('Revision ID to load'),
});
