/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Single source of truth for the `data-testid` strings added to the pilet.
 * Mirrors the ids in:
 *   - packages/pilet/src/Discovery.tsx
 *   - packages/pilet/src/ReviewAssessment.tsx
 *   - packages/pilet/src/ReviewAssessmentIssues.tsx
 *   - packages/pilet/src/EditInventoryModal.tsx
 *
 * Per-row ids are suffixed with the record's dbIdentifier (Oracle) or Server
 * Name (SQL Server) **as the engine stores it**, e.g.
 * `cell-recInstanceType-TESTCDB_PDB1`. For Oracle that is the normalised form:
 * a slash written in the inventory CSV (`TESTCDB/PDB1`) is rewritten to an
 * underscore on upload, so an id taken straight from the CSV matches nothing.
 */

// ── Discovery (inventory upload) ──────────────────────────────────────────────
export const INPUT_INVENTORY_FILE = 'input-inventory-file';
export const MODAL_UPLOAD_COMMENT = 'modal-upload-comment';
export const INPUT_UPLOAD_COMMENT = 'input-upload-comment';
export const BTN_UPLOAD_CONFIRM = 'btn-upload-confirm';
export const BTN_UPLOAD_CSV = 'btn-upload-csv';
export const BTN_SUBMIT_INVENTORY = 'btn-submit-inventory';

// ── Review recommended migration ──────────────────────────────────────────────
export const RECOMMENDATION_SUMMARY = 'recommendation-summary';
export const REPORT_GENERATING = 'report-generating';
export const REPORT_BODY = 'report-body';
export const REPORT_OUTDATED_WARNING = 'report-outdated-warning';
export const ASSESSMENT_RESULTS_TABLE = 'assessment-results-table';
export const BTN_UNDO_EDITS = 'btn-undo-edits';
export const BTN_REASSESS = 'btn-reassess';
export const BTN_ACCEPT = 'btn-accept';
export const SKIP_REPORT_CONFIRM = 'skip-report-confirm';
export const BTN_SKIP_REPORT_YES = 'btn-skip-report-yes';

// ── Review assessment issues ──────────────────────────────────────────────────
export const ITEMS_TO_RESOLVE_TABLE = 'items-to-resolve-table';
export const BTN_EXCLUDE_INCOMPLETE = 'btn-exclude-incomplete';
export const MODAL_CONFIRM_REASSESS = 'modal-confirm-reassess';
export const BTN_CONFIRM_REASSESS_YES = 'btn-confirm-reassess-yes';
export const BTN_CONFIRM_REASSESS_NO = 'btn-confirm-reassess-no';

// ── Edit modal ────────────────────────────────────────────────────────────────
export const EDIT_MODAL = 'edit-modal';
export const EDIT_TAB_RECOMMENDATIONS = 'edit-tab-recommendations';
export const INPUT_EDIT_COMMENT = 'input-edit-comment';
export const BTN_EDIT_SAVE = 'btn-edit-save';
export const BTN_EDIT_CANCEL = 'btn-edit-cancel';

// ── Per-row / per-field id builders ───────────────────────────────────────────
export const cellId = (fieldKey: string, dbId: string): string =>
  `cell-${fieldKey}-${dbId}`;
export const dbIdCellId = (dbId: string): string => `cell-dbIdentifier-${dbId}`;
export const toggleIncludedId = (dbId: string): string =>
  `toggle-included-${dbId}`;
export const editRecordBtnId = (dbId: string): string =>
  `btn-edit-record-${dbId}`;
export const trailTriggerId = (dbId: string): string => `trail-trigger-${dbId}`;
export const trailContentId = (dbId: string): string => `trail-content-${dbId}`;
export const fieldId = (fieldKey: string): string => `field-${fieldKey}`;

// ── Platform shell (no data-testids — matched by role + accessible name) ──────

/** Escape a string for safe use inside a RegExp. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Pattern matching exactly one workflow option in the create-migration
 * dropdown.
 *
 * Each option's accessible name is the workflow name followed by its version,
 * because Cloudscape appends the option `description` and the create form sets
 * that to the workflow's latest version — "Oracle DB Migration Latest version:
 * 1.0.0" on current builds, "Oracle DB Migration v1.0.0" on older ones. Accept
 * either so the specs run against both a local build and a deployed instance.
 *
 * Both ends have to be pinned:
 *   - Leading `^`, or "Oracle DB Migration" also matches "Mixed Oracle & SQL
 *     Server DB Migration".
 *   - Trailing version, or it matches anything sharing the prefix. Cloning a
 *     workflow in the UI names it "<name> (clone)", so one clone left on a
 *     shared deployment made this ambiguous and Playwright strict mode failed
 *     the run. Only engine-registered workflows carry the version suffix.
 */
export const workflowOptionPattern = (workflowName: string): RegExp =>
  new RegExp(
    `^${escapeRegExp(workflowName)}\\s+(?:v\\d|Latest version:\\s*\\d)`,
  );
