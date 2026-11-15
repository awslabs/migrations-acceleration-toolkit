/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  ASSESSMENT_STATUS_FAILURE,
  ASSESSMENT_STATUS_PENDING,
  ASSESSMENT_STATUS_SUCCESS,
  isIncompleteAssessmentStatus,
} from '@mat/engine-database-api/dist/schema/inventory.js';

import type { InventoryRecord } from './inventory-fields';

/**
 * The `assessmentStatus` vocabulary and the "is this row unresolved?" predicate,
 * re-exported from the engine API so the UI and the engine can never disagree on
 * what a status means.
 */
export {
  ASSESSMENT_STATUS_FAILURE,
  ASSESSMENT_STATUS_PENDING,
  ASSESSMENT_STATUS_SUCCESS,
  isIncompleteAssessmentStatus,
};

/** How a status is presented: a Cloudscape indicator type plus its i18n key. */
export interface AssessmentStatusPresentation {
  type: 'success' | 'pending' | 'error';
  labelKey: string;
}

/**
 * Map an `assessmentStatus` to the indicator the user sees, or `null` when
 * nothing has been assessed yet — callers render their own placeholder for that
 * (they disagree on it: `-` in the tables, `—` in the migration overview).
 *
 * Pure and exported so the mapping is testable in the pilet's node environment,
 * which cannot render the component. That matters because the `error` branch has
 * to stay exactly {@link isIncompleteAssessmentStatus}: if the two drift, the
 * page shows a red "Incomplete" for a row the re-assess gate is happy to leave
 * alone (or the reverse). A test pins them together.
 */
export function describeAssessmentStatus(
  status: string | undefined,
): AssessmentStatusPresentation | null {
  if (status === ASSESSMENT_STATUS_SUCCESS) {
    return { type: 'success', labelKey: 'assessment.completed' };
  }
  if (status === ASSESSMENT_STATUS_PENDING) {
    return { type: 'pending', labelKey: 'assessment.pendingAssessment' };
  }
  if (isIncompleteAssessmentStatus(status)) {
    return { type: 'error', labelKey: 'assessment.incomplete' };
  }
  return null;
}

/**
 * Records the review-assessment-issues page still counts as unresolved when the
 * user hits "Re-assess" — an assessment ran and did not succeed, and the row is
 * still included in the migration. Paired with their index in the filtered set,
 * which is the `recordIndex` the update procedure expects.
 *
 * Two states are deliberately NOT unresolved:
 *   - a row corrected by hand, now `pending` — including it in the
 *     re-assessment is the whole point of correcting it;
 *   - a row the user switched to "not included", whatever its status — an
 *     explicit exclusion wins over anything the assessment said, and the
 *     assessment skips those records anyway.
 */
export function findIncompleteIncluded<
  T extends Pick<InventoryRecord, 'assessmentStatus' | 'included'>,
>(records: T[]): { record: T; recordIndex: number }[] {
  return records
    .map((record, recordIndex) => ({ record, recordIndex }))
    .filter(
      ({ record }) =>
        isIncompleteAssessmentStatus(record.assessmentStatus) &&
        record.included !== false,
    );
}
