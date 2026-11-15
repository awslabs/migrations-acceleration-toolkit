/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  ASSESSMENT_STATUS_FAILURE,
  ASSESSMENT_STATUS_PENDING,
  ASSESSMENT_STATUS_SUCCESS,
  describeAssessmentStatus,
  findIncompleteIncluded,
  isIncompleteAssessmentStatus,
} from './assessment-status';

type Row = {
  dbIdentifier: string;
  assessmentStatus?: string;
  included?: boolean;
};

/** The gate behind the "Exclude incomplete assessments?" prompt on Re-assess. */
function unresolved(rows: Row[]): string[] {
  return findIncompleteIncluded(rows).map(({ record }) => record.dbIdentifier);
}

describe('describeAssessmentStatus', () => {
  it('maps the three real statuses to their indicators', () => {
    expect(describeAssessmentStatus(ASSESSMENT_STATUS_SUCCESS)).toEqual({
      type: 'success',
      labelKey: 'assessment.completed',
    });
    expect(describeAssessmentStatus(ASSESSMENT_STATUS_PENDING)).toEqual({
      type: 'pending',
      labelKey: 'assessment.pendingAssessment',
    });
    expect(describeAssessmentStatus(ASSESSMENT_STATUS_FAILURE)).toEqual({
      type: 'error',
      labelKey: 'assessment.incomplete',
    });
  });

  it('renders nothing for a row that has not been assessed', () => {
    // Not a red "Incomplete": the re-assess gate does not treat an unset status
    // as unresolved, so showing an error for it would put what the user reads
    // out of step with what Re-assess does. Callers supply the placeholder.
    expect(describeAssessmentStatus(undefined)).toBeNull();
    expect(describeAssessmentStatus('')).toBeNull();
  });

  it('shows an unrecognised status as incomplete', () => {
    expect(describeAssessmentStatus('weird')?.type).toBe('error');
  });

  it('shows the error indicator for exactly the statuses the gate calls unresolved', () => {
    // The invariant behind the shared renderer: the `error` branch IS
    // isIncompleteAssessmentStatus. Pinned here so the two cannot drift.
    for (const status of [
      ASSESSMENT_STATUS_SUCCESS,
      ASSESSMENT_STATUS_PENDING,
      ASSESSMENT_STATUS_FAILURE,
      'weird',
      '',
      undefined,
    ]) {
      expect(
        describeAssessmentStatus(status)?.type === 'error',
        `status ${JSON.stringify(status)}`,
      ).toBe(isIncompleteAssessmentStatus(status));
    }
  });
});

describe('findIncompleteIncluded', () => {
  it('counts a failed row that is still included', () => {
    expect(
      unresolved([
        { dbIdentifier: 'rac', assessmentStatus: ASSESSMENT_STATUS_FAILURE },
      ]),
    ).toEqual(['rac']);
  });

  it('ignores a row the user has corrected', () => {
    // The bug: a corrected row kept its `failure` status and so was still
    // offered up for exclusion. It is now `pending`, and re-assessing it is
    // exactly what the user asked for.
    expect(
      unresolved([
        { dbIdentifier: 'rac', assessmentStatus: ASSESSMENT_STATUS_PENDING },
      ]),
    ).toEqual([]);
  });

  it('ignores a row the user switched to "not included", however it assessed', () => {
    // An explicit exclusion wins over the assessment result, corrected or not.
    expect(
      unresolved([
        {
          dbIdentifier: 'failed-excluded',
          assessmentStatus: ASSESSMENT_STATUS_FAILURE,
          included: false,
        },
        {
          dbIdentifier: 'corrected-excluded',
          assessmentStatus: ASSESSMENT_STATUS_PENDING,
          included: false,
        },
      ]),
    ).toEqual([]);
  });

  it('ignores successful and not-yet-assessed rows', () => {
    expect(
      unresolved([
        { dbIdentifier: 'ok', assessmentStatus: ASSESSMENT_STATUS_SUCCESS },
        { dbIdentifier: 'fresh' },
      ]),
    ).toEqual([]);
  });

  it('treats a missing `included` as included', () => {
    expect(
      unresolved([
        { dbIdentifier: 'rac', assessmentStatus: ASSESSMENT_STATUS_FAILURE },
      ]),
    ).toEqual(['rac']);
    expect(
      unresolved([
        {
          dbIdentifier: 'rac',
          assessmentStatus: ASSESSMENT_STATUS_FAILURE,
          included: true,
        },
      ]),
    ).toEqual(['rac']);
  });

  it('reports the index within the set it was given', () => {
    // That index is the `recordIndex` the update procedure resolves against the
    // filtered set, so it must be the position in `itemsToResolve` — not a
    // position in the surviving matches.
    const matched = findIncompleteIncluded([
      {
        dbIdentifier: 'corrected',
        assessmentStatus: ASSESSMENT_STATUS_PENDING,
      },
      { dbIdentifier: 'rac', assessmentStatus: ASSESSMENT_STATUS_FAILURE },
    ]);

    expect(matched).toHaveLength(1);
    expect(matched[0].recordIndex).toBe(1);
  });

  it('mixes the states the page actually shows after a partial fix', () => {
    expect(
      unresolved([
        { dbIdentifier: 'fixed', assessmentStatus: ASSESSMENT_STATUS_PENDING },
        {
          dbIdentifier: 'still-broken',
          assessmentStatus: ASSESSMENT_STATUS_FAILURE,
        },
        {
          dbIdentifier: 'dropped',
          assessmentStatus: ASSESSMENT_STATUS_FAILURE,
          included: false,
        },
      ]),
    ).toEqual(['still-broken']);
  });
});
