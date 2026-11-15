/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Whether the report on screen is announced as covering the current
 * include/exclude choices. This is what stops a report built for a different
 * set of databases being presented as the current one — and finalized on.
 */
import { describe, it, expect } from 'vitest';
import { isReportOutdated } from './report-freshness';

const base = {
  reportGenerated: true,
  reportExcludedDbIdentifiers: ['db-b'],
  currentExcludedDbIdentifiers: ['db-b'],
  generating: false,
  inventoryLoaded: true,
};

describe('isReportOutdated', () => {
  it('is false when the report covers the inclusion set on screen', () => {
    expect(isReportOutdated(base)).toBe(false);
  });

  it('ignores the order the databases come in', () => {
    expect(
      isReportOutdated({
        ...base,
        reportExcludedDbIdentifiers: ['db-b', 'db-a'],
        currentExcludedDbIdentifiers: ['db-a', 'db-b'],
      }),
    ).toBe(false);
  });

  it('is true when a database has been excluded since the report', () => {
    // How this is reached: the regeneration failed, or was abandoned after the
    // inventory moved faster than it could render. The task reads `ready`
    // either way, so nothing else tells the user.
    expect(
      isReportOutdated({
        ...base,
        currentExcludedDbIdentifiers: ['db-b', 'db-c'],
      }),
    ).toBe(true);
  });

  it('is true when a database has been put back since the report', () => {
    expect(
      isReportOutdated({ ...base, currentExcludedDbIdentifiers: [] }),
    ).toBe(true);
  });

  it('does not flag an edit that left the inclusion set alone', () => {
    // Every record edit saves a new revision, but only an inclusion change
    // regenerates the report. Comparing revisions would warn here — with
    // nothing on the screen able to clear it — about an edit that cannot have
    // changed which databases the report covers.
    expect(
      isReportOutdated({
        ...base,
        reportExcludedDbIdentifiers: ['db-b'],
        currentExcludedDbIdentifiers: ['db-b'],
      }),
    ).toBe(false);
  });

  it('is false while a render is in progress', () => {
    // The spinner already explains the mismatch; two warnings would be noise.
    expect(
      isReportOutdated({
        ...base,
        currentExcludedDbIdentifiers: [],
        generating: true,
      }),
    ).toBe(false);
  });

  it('is false when there is no report to be out of date', () => {
    expect(isReportOutdated({ ...base, reportGenerated: false })).toBe(false);
  });

  it('treats a report that does not say what it covered as outdated', () => {
    // Fails closed: unable to prove the report matches is not the same as it
    // matching, and that confusion is the bug this module prevents.
    expect(
      isReportOutdated({ ...base, reportExcludedDbIdentifiers: undefined }),
    ).toBe(true);
  });

  it('stays quiet until the inventory has loaded', () => {
    // Nothing on screen for the report to disagree with yet.
    expect(
      isReportOutdated({
        ...base,
        reportExcludedDbIdentifiers: undefined,
        currentExcludedDbIdentifiers: [],
        inventoryLoaded: false,
      }),
    ).toBe(false);
  });
});
