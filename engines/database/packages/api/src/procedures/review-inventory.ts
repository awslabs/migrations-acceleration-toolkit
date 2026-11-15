/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  ReviewInventoryInputSchema,
  SubmitReviewInventoryInputSchema,
  SubmitReviewInventoryOutputSchema,
  ReviewInventoryTaskStateSchema,
  GetInventoryByRevisionInputSchema,
  type IReviewInventoryTaskState,
} from '../schema/review-inventory.js';
import { InventoryDataSchema } from '../schema/discovery.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import {
  deriveInventoryScope,
  findLatestRevisionInScope,
  loadRevision,
} from './inventory-io.js';
import { loadStageEntities } from './inventory-entities.js';
import { createTaskStateStore } from './task-state-store.js';
import { TRPCError } from '@trpc/server';

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IReviewInventoryTaskState>('review-inventory');

/**
 * reviewInventory - User task initiator.
 * Stores task state and returns immediately. Waits for user to approve/reject via pilet.
 * Automatically resolves the latest inventory revision for the migration.
 */
export const reviewInventory = publicProcedure
  .input(ReviewInventoryInputSchema)
  .mutation(async (opts) => {
    const { token, callback, migrationId, activityId } = opts.input;

    await ensureTasksDir();

    const scope = deriveInventoryScope(activityId);
    const latestRevision = await findLatestRevisionInScope(migrationId, scope);
    if (!latestRevision) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `No inventory found for migration ${migrationId} in scope ${scope ?? '(root)'}`,
      });
    }

    const taskState: IReviewInventoryTaskState = {
      migrationId,
      activityId,
      inventoryRevisionId: latestRevision.revisionId,
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };

    await writeTaskState(token, taskState);

    console.log(
      `[ReviewInventory] Created task ${token} for migration ${migrationId}, activity ${activityId}, scope ${scope ?? '(root)'}, latest revision ${latestRevision.revisionId}`,
    );

    return {};
  });

/**
 * Get the current state of a review-inventory task.
 */
export const getReviewInventoryState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_review_inventory_state',
      description:
        'Get the current state of a review-inventory task by its token. Returns status, migration ID, inventory revision, and decision details.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(ReviewInventoryTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review inventory task not found for token: ${token}`,
      });
    }
  });

/**
 * Get inventory data for the review task (loads the revision specified in the task).
 */
export const getReviewInventory = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_review_inventory',
      description:
        'Get the inventory data associated with a review-inventory task. Loads the inventory revision specified in the task state.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(InventoryDataSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    let taskState: IReviewInventoryTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review inventory task not found for token: ${token}`,
      });
    }

    return loadRevision(taskState.migrationId, taskState.inventoryRevisionId);
  });

/**
 * Get inventory data by migration ID and revision ID directly.
 * Allows viewing previous revisions across different task tokens.
 */
export const getInventoryByRevision = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_inventory_by_revision',
      description:
        'Get inventory data by migration ID and revision ID directly. Allows viewing previous revisions across different task tokens.',
    },
  })
  .input(GetInventoryByRevisionInputSchema)
  .output(InventoryDataSchema)
  .query(async (opts) => {
    const { migrationId, revisionId } = opts.input;
    return loadRevision(migrationId, revisionId);
  });

/**
 * Submit a review decision - completes the review-inventory user task.
 * On approval: calls back to MAT with success status.
 * On rejection: calls back to MAT with failure status (triggers BPMN error boundary).
 */
export const submitReviewInventory = publicProcedure
  .input(SubmitReviewInventoryInputSchema)
  .output(SubmitReviewInventoryOutputSchema)
  .mutation(async (opts) => {
    const { token, approved, message } = opts.input;

    let taskState: IReviewInventoryTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review inventory task not found for token: ${token}`,
      });
    }

    if (taskState.status !== 'pending') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task already completed with status: ${taskState.status}`,
      });
    }

    const decidedAt = new Date().toISOString();

    taskState.status = approved ? 'approved' : 'rejected';
    taskState.message = message;
    taskState.decidedAt = decidedAt;
    await writeTaskState(token, taskState);

    console.log(
      `[ReviewInventory] Decision for ${token}: ${approved ? 'APPROVED' : 'REJECTED'} — "${message}"`,
    );

    // Push current inventory to the platform on approval. Records have been
    // reviewed but not yet assessed, so the stage default status is `discovered`.
    const entities = approved
      ? await loadStageEntities(
          taskState.migrationId,
          taskState.inventoryRevisionId,
          'discovered',
        )
      : undefined;

    // Rejection reports a failure so the workflow's BPMN error boundary fires,
    // following the mat-core approve pattern.
    const callbackBody = approved
      ? {
          token,
          status: 'success' as const,
          output: {
            approved,
            message,
            decidedAt,
            inventoryRevisionId: taskState.inventoryRevisionId,
            entities,
          },
        }
      : {
          token,
          status: 'failure' as const,
          error: { code: 'REJECTED', message },
        };

    try {
      const response = await fetch(taskState.callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(callbackBody),
      });

      if (!response.ok) {
        console.error(
          `[ReviewInventory] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(`[ReviewInventory] Callback successful for token ${token}`);
      }
    } catch (error) {
      console.error(
        `[ReviewInventory] Callback error for token ${token}:`,
        error,
      );
    }

    return { status: taskState.status };
  });
