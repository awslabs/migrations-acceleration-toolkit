/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { CsvFieldType } from '../schema/inventory.js';
import { SQLSERVER_CSV_FIELD_DEFS } from '../schema/sqlserver-inventory.js';

export const sqlServerTypeOf = (header: string): CsvFieldType =>
  SQLSERVER_CSV_FIELD_DEFS[header].type as CsvFieldType;

/**
 * Build a CSV of just these columns, usually an engine's required ones, with a
 * row of typed dummy values for each of `rows`, which sets specific columns'
 * values, or one row when none is given.
 */
export function buildRequiredOnlyCsv(
  requiredHeaders: string[],
  typeOf: (header: string) => CsvFieldType,
  ...rows: Record<string, string>[]
): string {
  const value = (header: string, overrides: Record<string, string>): string => {
    if (header in overrides) return overrides[header];
    switch (typeOf(header)) {
      case 'boolean':
        return 'N';
      case 'integer':
      case 'float':
      case 'percentage':
        return '1';
      case 'list':
        return 'None';
      default:
        // Give a couple of columns realistic-looking strings.
        if (/version/i.test(header)) return '19.0.0.0.0';
        if (/edition/i.test(header)) return 'Enterprise Edition';
        if (/region/i.test(header)) return 'us-east-1';
        return 'test';
    }
  };
  const lines = (rows.length > 0 ? rows : [{}]).map((overrides) =>
    requiredHeaders.map((header) => value(header, overrides)).join(','),
  );
  return [requiredHeaders.join(','), ...lines, ''].join('\n');
}
