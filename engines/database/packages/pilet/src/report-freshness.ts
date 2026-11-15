/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Whether the report on screen covers the user's current include/exclude
 * choices.
 *
 * The engine records the inclusion set each report was rendered from, and this
 * compares it with what the table is showing. It matters because the report can
 * legitimately fall behind: a regeneration that failed, or one abandoned after
 * the inventory moved faster than it could render. The task reads `ready` in
 * both cases, so without this the user would be shown a report for a different
 * set of databases with nothing to say so — and could finalize on it.
 *
 * Note this deliberately compares the inclusion SET, not revision ids. Every
 * record edit saves a new revision, while only an inclusion change regenerates
 * the report, so comparing revisions flags the report as out of date after an
 * edit that cannot have changed it — and nothing on the screen would ever clear
 * it. (The engine still compares revisions internally to decide what to
 * render; that is a different question.)
 */
export interface ReportFreshnessInput {
  /** A report exists on disk. */
  reportGenerated: boolean;
  /** The databases excluded when that report was rendered, as the engine recorded them. */
  reportExcludedDbIdentifiers?: string[];
  /** The databases excluded in the inventory on screen. */
  currentExcludedDbIdentifiers: string[];
  /** A render is in progress — the spinner already explains the mismatch. */
  generating: boolean;
  /** The inventory has loaded; before that there is nothing to compare against. */
  inventoryLoaded: boolean;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, i) => value === right[i]);
}

/**
 * True when there is a report to read, it does not cover the inclusion set on
 * screen, and nothing is currently being rendered to fix that.
 */
export function isReportOutdated(input: ReportFreshnessInput): boolean {
  const {
    reportGenerated,
    reportExcludedDbIdentifiers,
    currentExcludedDbIdentifiers,
    generating,
    inventoryLoaded,
  } = input;
  // Nothing to be out of date, or the spinner already explains the mismatch.
  if (!reportGenerated || generating) return false;
  // Nothing to compare against yet: with no inventory on screen there is no
  // table for the report to disagree with.
  if (!inventoryLoaded) return false;
  // A report exists but does not say which databases it covered — one written
  // before the engine recorded this, or a regeneration that died before saving
  // it. Fail CLOSED: being unable to prove the report matches is not the same
  // as it matching, and presenting a report for a different include/exclude set
  // as current is the bug this module exists to prevent. A warning on a report
  // that was fine is the cheaper mistake.
  if (!reportExcludedDbIdentifiers) return true;
  return !sameSet(reportExcludedDbIdentifiers, currentExcludedDbIdentifiers);
}
