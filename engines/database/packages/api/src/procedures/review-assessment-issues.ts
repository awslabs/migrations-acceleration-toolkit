/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  ReviewAssessmentIssuesInputSchema,
  ReviewAssessmentIssuesInventoryOutputSchema,
  UpdateReviewAssessmentIssuesRecordInputSchema,
  SubmitReviewAssessmentIssuesOutputSchema,
  ReviewAssessmentIssuesTaskStateSchema,
  type IReviewAssessmentIssuesTaskState,
} from '../schema/review-assessment-issues.js';
import {
  ASSESSMENT_STATUS_PENDING,
  InventoryRecordSchema,
  markRecordPendingReassessment,
  mergeRecordPreservingStatusAndDerivedRecommendations,
  type IInventoryRecord,
} from '../schema/inventory.js';
import { computeFieldDiff } from '../schema/revision-history.js';
import type { IRevisionMetadata } from '../schema/revision-history.js';
import {
  appendScopedRevisionMetadata,
  deriveInventoryScope,
  findLatestRevisionIdInScope,
  loadRevision,
  saveRevisionInScope,
} from './inventory-io.js';
import { toInventoryEntities } from './inventory-entities.js';
import { createTaskStateStore } from './task-state-store.js';
import { applyTablesWithoutKeyEdit } from './tables-without-key.js';
import { applyDmsUnsupportedTypeEdit } from './dms-unsupported-types.js';
import { applyTablesWithoutPkListEdit } from './oracle-dms-scope.js';
import { TRPCError } from '@trpc/server';
import { checkEditedDbIdentifier } from '../schema/db-identifier.js';
import { TaskTokenInputSchema } from '../schema/task.js';

const { ensureTasksDir, readTaskState, writeTaskState } =
  createTaskStateStore<IReviewAssessmentIssuesTaskState>(
    'review-assessment-issues',
  );

/**
 * Filter records based on task state filters.
 * Returns an array of { record, originalIndex } pairs.
 * filterAssessmentErrorCode is an optional regex pattern matched against the record's
 * assessmentErrorCode. The assessment workflows review all failures in a single task using
 * only a status filter, but the error-code filter remains available for callers that need it.
 * Records with no assessmentErrorCode are treated as having the synthetic code "UNKNOWN_ERROR" for
 * matching purposes, so a pattern like "^(SIZING_|UNKNOWN_ERROR)" will capture them.
 *
 * Records awaiting re-assessment after a manual correction
 * ({@link ASSESSMENT_STATUS_PENDING}) always match. Their status/reason/code no
 * longer look like the failure that routed them here, so testing them against
 * the filters would drop a row out of "Items to resolve" into the read-only
 * "Other results" table the moment the user fixed it — and would shift the
 * filtered indices that `updateRecord` resolves against.
 */
export function filterRecords(
  records: IInventoryRecord[],
  filterStatus?: string,
  filterStatusReason?: string,
  filterAssessmentErrorCode?: string,
): { record: IInventoryRecord; originalIndex: number }[] {
  const errorCodeRegex = filterAssessmentErrorCode
    ? new RegExp(filterAssessmentErrorCode.trim())
    : undefined;

  return records
    .map((record, idx) => ({ record, originalIndex: idx }))
    .filter(({ record }) => {
      if (record.assessmentStatus === ASSESSMENT_STATUS_PENDING) return true;
      if (filterStatus && record.assessmentStatus !== filterStatus)
        return false;
      if (
        filterStatusReason &&
        record.assessmentStatusReason !== filterStatusReason
      )
        return false;
      if (errorCodeRegex) {
        // Records with no assessmentErrorCode are treated as UNKNOWN_ERROR
        const effectiveCode = record.assessmentErrorCode ?? 'UNKNOWN_ERROR';
        if (!errorCodeRegex.test(effectiveCode)) return false;
      }
      return true;
    });
}

/**
 * reviewAssessmentIssues - User task initiator.
 * Stores task state with status/statusReason filters and returns immediately.
 * Edits are stored locally in the task state (not as new revisions) to avoid
 * conflicts with parallel review tasks operating on different filtered subsets.
 */
export const reviewAssessmentIssues = publicProcedure
  .input(ReviewAssessmentIssuesInputSchema)
  .mutation(async (opts) => {
    const { input, token, callback, migrationId, activityId } = opts.input;
    const {
      status: filterStatus,
      statusReason: filterStatusReason,
      assessmentErrorCode: filterAssessmentErrorCode,
    } = input;

    await ensureTasksDir();

    const scope = deriveInventoryScope(activityId);
    const latestRevisionId = await findLatestRevisionIdInScope(
      migrationId,
      scope,
    );

    const taskState: IReviewAssessmentIssuesTaskState = {
      migrationId,
      activityId,
      callback,
      createdAt: new Date().toISOString(),
      status: 'pending',
      filterStatus,
      filterStatusReason,
      filterAssessmentErrorCode,
      currentRevisionId: latestRevisionId,
    };

    await writeTaskState(token, taskState);

    console.log(
      `[ReviewAssessmentIssues] Created task ${token} for migration ${migrationId}, activity ${activityId}, scope ${scope ?? '(root)'}` +
        (filterStatus ? `, filter status=${filterStatus}` : '') +
        (filterStatusReason ? `, filter reason=${filterStatusReason}` : '') +
        (filterAssessmentErrorCode
          ? `, filter errorCode=${filterAssessmentErrorCode}`
          : ''),
    );

    return {};
  });

/**
 * Get the current state of a reviewAssessmentIssues task.
 */
export const getReviewAssessmentIssuesState = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_review_assessment_issues_state',
      description:
        'Get the current state of a review-assessment-issues task by its token.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(ReviewAssessmentIssuesTaskStateSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    try {
      return await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment issues task not found for token: ${token}`,
      });
    }
  });

/**
 * Get inventory data for the review assessment issues task.
 * Returns both the filtered records (items to resolve) and the remaining records (other results).
 * The pilet uses itemsToResolve for the editable table and otherResults for a read-only expandable section.
 */
export const getReviewAssessmentIssuesInventory = publicProcedure
  .meta({
    mcp: {
      enabled: true,
      name: 'get_review_assessment_issues_inventory',
      description:
        'Get the inventory data for a review-assessment-issues task, split into items to resolve and other results.',
    },
  })
  .input(TaskTokenInputSchema)
  .output(ReviewAssessmentIssuesInventoryOutputSchema)
  .query(async (opts) => {
    const { token } = opts.input;
    let taskState: IReviewAssessmentIssuesTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment issues task not found for token: ${token}`,
      });
    }
    if (!taskState.currentRevisionId) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'No inventory data available yet',
      });
    }

    const fullData = await loadRevision(
      taskState.migrationId,
      taskState.currentRevisionId,
    );

    // Apply server-side filtering to get items to resolve
    const filtered = filterRecords(
      fullData.records,
      taskState.filterStatus,
      taskState.filterStatusReason,
      taskState.filterAssessmentErrorCode,
    );

    // Build the complement set (other results)
    const matchingIndices = new Set(
      filtered.map(({ originalIndex }) => originalIndex),
    );
    const otherResults = fullData.records.filter(
      (_, idx) => !matchingIndices.has(idx),
    );

    return {
      migrationId: fullData.migrationId,
      revisionId: fullData.revisionId,
      fileName: fullData.fileName,
      uploadedAt: fullData.uploadedAt,
      itemsToResolve: filtered.map(({ record }) => record),
      otherResults,
    };
  });

/**
 * Update a single inventory record during review.
 * The recordIndex is the index within the FILTERED set (not the full inventory).
 * The edit is applied to the latest revision at the correct original index,
 * so parallel tasks editing different filtered subsets don't conflict.
 */
export const updateReviewAssessmentIssuesRecord = publicProcedure
  .input(UpdateReviewAssessmentIssuesRecordInputSchema)
  .mutation(async (opts) => {
    const { token, recordIndex, comment, resolvedField } = opts.input;
    let taskState: IReviewAssessmentIssuesTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment issues task not found for token: ${token}`,
      });
    }
    if (taskState.status !== 'pending') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Task has already been completed',
      });
    }
    if (!taskState.currentRevisionId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'No inventory data available yet',
      });
    }

    // Load the latest revision (not necessarily the task's revision — could have been
    // updated by a parallel task). Scoped to this sub-workflow's inventory.
    const scope = deriveInventoryScope(taskState.activityId);
    const latestRevisionId = await findLatestRevisionIdInScope(
      taskState.migrationId,
      scope,
    );
    const revisionToEdit = latestRevisionId || taskState.currentRevisionId;
    const currentData = await loadRevision(
      taskState.migrationId,
      revisionToEdit,
    );

    // Resolve the filtered index to the original index in the full inventory
    const filtered = filterRecords(
      currentData.records,
      taskState.filterStatus,
      taskState.filterStatusReason,
      taskState.filterAssessmentErrorCode,
    );

    if (recordIndex < 0 || recordIndex >= filtered.length) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Filtered record index ${recordIndex} out of range (0-${filtered.length - 1})`,
      });
    }

    const originalIndex = filtered[recordIndex].originalIndex;
    const checked = checkEditedDbIdentifier(
      currentData.records,
      originalIndex,
      opts.input.record,
    );
    if (checked.problem !== undefined) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: checked.problem });
    }
    const { record } = checked;
    const oldRecord = currentData.records[originalIndex];

    // Update only the specific record at the original index. Preserve the
    // assessment status fields and the derived recommendation fields, but allow
    // edits to recommendation *lever* fields so a user can correct an
    // out-of-bound override that caused a sizing failure (the deadlock fix).
    const merged = mergeRecordPreservingStatusAndDerivedRecommendations(
      oldRecord,
      applyTablesWithoutPkListEdit(
        oldRecord,
        applyDmsUnsupportedTypeEdit(
          oldRecord,
          applyTablesWithoutKeyEdit(oldRecord, record),
        ),
      ),
    );

    // Correcting the row's data invalidates the failed assessment behind it, so
    // move it to "pending assessment": the re-assess gate then includes it
    // instead of offering to exclude the very row the user just fixed.
    //
    // Flipping `included` alone is not a correction — the "Exclude incomplete
    // assessments" action and the per-row include toggle both come through this
    // same procedure, and marking those rows pending would both mislabel them
    // and undo the exclusion the user asked for.
    //
    // The comparison runs against a schema-normalised copy of the stored record
    // because the incoming payload has already been through
    // `InventoryRecordSchema`: a field carrying a schema default that an older
    // revision predates would otherwise appear on one side only and make every
    // include/exclude toggle look like an edit.
    const normalised = InventoryRecordSchema.safeParse(oldRecord);
    const baseline = normalised.success
      ? (normalised.data as IInventoryRecord)
      : oldRecord;
    const isDataCorrection = computeFieldDiff(baseline, merged).some(
      (change) => change.fieldKey !== 'included',
    );

    const updatedRecords = [...currentData.records];
    updatedRecords[originalIndex] = isDataCorrection
      ? markRecordPendingReassessment(merged)
      : merged;

    const newRecord = updatedRecords[originalIndex];

    // Save as new revision scoped to this sub-workflow
    const { revisionId } = await saveRevisionInScope(
      taskState.migrationId,
      updatedRecords,
      currentData.fileName,
      scope,
    );

    // Compute field diff and append revision metadata
    const changes = computeFieldDiff(oldRecord, newRecord);
    // Force a change entry for the resolved field even if value is unchanged
    if (resolvedField && !changes.some((c) => c.fieldKey === resolvedField)) {
      const currentVal = (newRecord as Record<string, unknown>)[resolvedField];
      changes.push({
        fieldKey: resolvedField,
        previousValue: currentVal,
        newValue: currentVal,
      });
    }
    const metadata: IRevisionMetadata = {
      revisionId,
      timestamp: new Date().toISOString(),
      editSource: 'manual',
      comment,
      recordChanges: [
        {
          recordIndex: originalIndex,
          dbIdentifier: newRecord.dbIdentifier,
          changes,
        },
      ],
    };
    await appendScopedRevisionMetadata(taskState.migrationId, metadata, scope);

    taskState.currentRevisionId = revisionId;
    await writeTaskState(token, taskState);

    console.log(
      `[ReviewAssessmentIssues] Updated filtered record ${recordIndex} (original index ${originalIndex}), new revision ${revisionId}`,
    );

    return { revisionId, recordCount: filtered.length };
  });

/**
 * Submit review assessment issues - completes the user task.
 * On submit, merges any edits from this task into the latest revision
 * to avoid overwriting changes from parallel tasks.
 */
export const submitReviewAssessmentIssues = publicProcedure
  .input(TaskTokenInputSchema)
  .output(SubmitReviewAssessmentIssuesOutputSchema)
  .mutation(async (opts) => {
    const { token } = opts.input;
    let taskState: IReviewAssessmentIssuesTaskState;
    try {
      taskState = await readTaskState(token);
    } catch {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Review assessment issues task not found for token: ${token}`,
      });
    }
    if (taskState.status !== 'pending') {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Task already completed with status: ${taskState.status}`,
      });
    }
    if (!taskState.currentRevisionId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'No inventory data available yet.',
      });
    }

    // Use the task's current revision (which includes this task's edits)
    const inventoryRevisionId = taskState.currentRevisionId;
    const currentData = await loadRevision(
      taskState.migrationId,
      inventoryRevisionId,
    );

    taskState.status = 'completed';
    taskState.submittedRevisionId = inventoryRevisionId;
    await writeTaskState(token, taskState);

    console.log(
      `[ReviewAssessmentIssues] Submitted revision ${inventoryRevisionId} for migration ${taskState.migrationId}`,
    );

    // Push current inventory to the platform. Records that assessed
    // successfully are `assessed`; any that failed stay `discovered`.
    const entities = toInventoryEntities(
      currentData.records as Array<Record<string, unknown>>,
      'discovered',
    );

    try {
      const response = await fetch(taskState.callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          status: 'success',
          output: {
            inventoryRevisionId,
            recordCount: currentData.records.length,
            entities,
          },
        }),
      });
      if (!response.ok) {
        console.error(
          `[ReviewAssessmentIssues] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      } else {
        console.log(
          `[ReviewAssessmentIssues] Callback successful for token ${token}`,
        );
      }
    } catch (error) {
      console.error(
        `[ReviewAssessmentIssues] Callback error for token ${token}:`,
        error,
      );
    }

    return { status: 'completed', inventoryRevisionId };
  });
