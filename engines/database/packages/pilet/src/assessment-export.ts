/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * CSV export for the Review Assessment Results table.
 *
 * Produces a single downloadable CSV that contains, for every database row:
 *   - all inventory input columns (engine-specific: Oracle vs SQL Server),
 *   - any user-provided annotation columns present on the records,
 *   - all assessment recommendation fields (including the calculated cost
 *     results — storage/instance yearly USD, RI and Savings Plan pricing),
 *   - the assessment status + status reason, and
 *   - the assessment event trail.
 *
 * The heavy lifting (which columns exist for which engine) is reused from
 * `inventory-fields` so this export can never drift from the table columns.
 */
import {
  detectSourceEngine,
  getFieldsForEngine,
  getInputColumnsForEngine,
  getFieldGroupsForEngine,
  getTabColumnsForEngine,
  getKnownFieldKeysForEngine,
  getAnnotationFieldKeys,
  getRecommendationColumnsForEngine,
  hasLaborCostData,
  ASSESSMENT_STATUS_COLUMNS,
  type InventoryRecord,
  type SourceEngine,
} from './inventory-fields';

type TFn = (key: string, options?: Record<string, unknown>) => string;

/**
 * Inventory input columns in the same order the **View Inventory form**
 * (`ViewInventoryModal`) shows them: iterate the engine's inventory tabs, and
 * within each tab iterate the field groups, keeping the fields that belong to
 * that tab. Any input column not surfaced by the tab/group composition is
 * appended afterwards in the canonical input-column order so nothing is lost.
 * `dbIdentifier` is intentionally excluded here — it is always emitted first.
 */
export function getInventoryFormFieldOrder(engine: SourceEngine): string[] {
  const tabColumns = getTabColumnsForEngine(engine) as Record<
    string,
    readonly string[]
  >;
  const fieldGroups = getFieldGroupsForEngine(engine);
  const inputColumns = getInputColumnsForEngine(engine) as string[];
  const inputSet = new Set(inputColumns);

  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (key: string) => {
    if (inputSet.has(key) && key !== 'dbIdentifier' && !seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  };

  for (const columns of Object.values(tabColumns)) {
    const tabSet = new Set(columns);
    for (const group of fieldGroups) {
      for (const key of group.fields as string[]) {
        if (tabSet.has(key)) add(key);
      }
    }
  }
  // Safety net: input columns not captured above, in canonical order.
  for (const key of inputColumns) add(key);

  return ordered;
}

/**
 * Ordered, de-duplicated list of column keys to export for the given engine.
 * Order:
 *   1. `dbIdentifier` (always first)
 *   2. inventory input columns in View-Inventory-form order
 *   3. assessment status → status reason → event trail
 *   4. recommendation columns (incl. cost) in assessment-results-table order
 *   5. any user annotation columns
 *   6. `tags` (always last)
 * The `included` flag is intentionally omitted.
 */
export function getExportColumns(
  records: InventoryRecord[],
  engine: SourceEngine,
): string[] {
  const annotationKeys = getAnnotationFieldKeys(
    records,
    getKnownFieldKeysForEngine(engine),
  ).filter((k) => k !== 'tags' && k !== 'included');

  const columns: string[] = [];
  const seen = new Set<string>();
  const push = (key: string) => {
    if (!seen.has(key)) {
      seen.add(key);
      columns.push(key);
    }
  };

  push('dbIdentifier');
  getInventoryFormFieldOrder(engine).forEach(push);
  (ASSESSMENT_STATUS_COLUMNS as string[]).forEach(push);
  (
    getRecommendationColumnsForEngine(engine, {
      includeLaborCost: hasLaborCostData(records),
    }) as string[]
  ).forEach(push);
  annotationKeys.forEach(push);
  push('tags');

  return columns;
}

/** Human-readable header label for a column key (falls back to the key). */
export function getColumnLabel(
  key: string,
  engine: SourceEngine,
  t: TFn,
): string {
  const field = getFieldsForEngine(engine).find((f) => f.key === key);
  if (!field) return key; // annotation / unknown column → use the raw key
  const label = t(field.labelKey);
  // i18n returns the key back when there's no translation — fall back to the
  // field key so the header is still meaningful.
  return label === field.labelKey ? key : label;
}

/**
 * Format a single cell value for CSV output.
 * - Arrays: the event trail is joined with newlines (one event per line);
 *   other list fields (tags, feature usage, …) with "; ".
 * - Objects: JSON-serialised.
 * - Numbers/booleans/strings: their plain string form (raw numbers keep full
 *   precision so spreadsheets can re-compute on the cost columns).
 */
export function formatCellValue(key: string, value: unknown): string {
  if (value === undefined || value === null) return '';
  if (Array.isArray(value)) {
    return key === 'assessmentEventTrail'
      ? value.join('\n')
      : value.map((v) => String(v)).join('; ');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * Neutralize CSV/formula injection.
 *
 * Spreadsheet apps (Excel, Google Sheets, LibreOffice) interpret a cell whose
 * text begins with `=`, `+`, `-`, `@`, TAB or CR as a formula, so
 * user-controlled values (dbIdentifier, tags, status reasons, event trail,
 * annotation columns, …) could execute on open. Prefix such values with a
 * single quote so the app treats them as literal text.
 *
 * Genuine numbers (including negative costs like `-12.5`) are left untouched so
 * the numeric cost columns stay computable — only values that don't parse as a
 * finite number are prefixed.
 */
export function neutralizeCsvInjection(value: string): string {
  if (value === '') return value;
  const first = value[0];
  const dangerous =
    first === '=' ||
    first === '+' ||
    first === '-' ||
    first === '@' ||
    first === '\t' ||
    first === '\r';
  if (!dangerous) return value;
  // Preserve real numbers (e.g. "-12.5", "+3") — don't corrupt numeric cells.
  if (/^[-+]?\d/.test(value) && Number.isFinite(Number(value))) return value;
  return "'" + value;
}

/**
 * Escape a value for a CSV field: first neutralize formula injection, then
 * apply RFC 4180 quoting (quote when the value contains `"`, `,`, CR or LF).
 */
export function escapeCsvField(value: string): string {
  const safe = neutralizeCsvInjection(value);
  if (/[",\n\r]/.test(safe)) {
    return '"' + safe.replace(/"/g, '""') + '"';
  }
  return safe;
}

/**
 * Build the full CSV document (including a UTF-8 BOM so Excel renders it
 * correctly) for the assessment results table.
 */
export function buildAssessmentResultsCsv(
  records: InventoryRecord[],
  engine: SourceEngine,
  t: TFn,
): string {
  const columns = getExportColumns(records, engine);

  const headerRow = columns
    .map((key) => escapeCsvField(getColumnLabel(key, engine, t)))
    .join(',');

  const dataRows = records.map((record) =>
    columns
      .map((key) =>
        escapeCsvField(
          formatCellValue(key, (record as Record<string, unknown>)[key]),
        ),
      )
      .join(','),
  );

  // Prepend a BOM (U+FEFF) so Excel opens UTF-8 CSVs without mojibake.
  return '﻿' + [headerRow, ...dataRows].join('\r\n');
}

/**
 * Build the CSV from records and trigger a browser download. Detects the
 * source engine from the records so the correct engine-specific columns are
 * used. Returns the filename used.
 */
export function downloadAssessmentResultsCsv(
  records: InventoryRecord[],
  migrationId: string,
  t: TFn,
): string {
  const engine = detectSourceEngine(records);
  const csv = buildAssessmentResultsCsv(records, engine, t);
  const filename = `assessment-results-${migrationId || 'export'}.csv`;

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);

  return filename;
}
