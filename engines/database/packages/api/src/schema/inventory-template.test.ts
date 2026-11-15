/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { CSV_FIELD_DEFS } from './inventory.js';
import { SQLSERVER_CSV_FIELD_DEFS } from './sqlserver-inventory.js';
import {
  buildInventoryTemplateCsv,
  buildInventoryTemplateDescriptionCsv,
  getInventoryFieldPurposes,
  INVENTORY_TEMPLATE_FILENAMES,
} from './inventory-template.js';
import type { SourceEngine } from './source-engine.js';

/** Split a single CSV line respecting quoted cells (mirrors the parser). */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

const cases: { engine: SourceEngine; defs: Record<string, unknown> }[] = [
  { engine: 'oracle', defs: CSV_FIELD_DEFS },
  { engine: 'sqlserver', defs: SQLSERVER_CSV_FIELD_DEFS },
];

describe('inventory template generation', () => {
  for (const { engine, defs } of cases) {
    const expectedHeaders = Object.keys(defs);

    describe(engine, () => {
      it('template header row matches exactly the accepted CSV columns, in order', () => {
        const csv = buildInventoryTemplateCsv(engine);
        const lines = csv.split(/\r?\n/).filter((l) => l.length > 0);
        expect(lines).toHaveLength(1);
        expect(splitCsvLine(lines[0])).toEqual(expectedHeaders);
      });

      it('description file has one row per field with all documented attributes', () => {
        const csv = buildInventoryTemplateDescriptionCsv(engine);
        const lines = csv.split(/\r?\n/).filter((l) => l.length > 0);
        // header + one row per accepted column
        expect(lines).toHaveLength(expectedHeaders.length + 1);
        expect(splitCsvLine(lines[0])).toEqual([
          'Field Name',
          'Scope',
          'Type',
          'Mandatory/Optional',
          'Valid Range',
          'Purpose',
          'Example',
        ]);

        const rows = lines.slice(1).map(splitCsvLine);
        // Field names line up with the accepted columns, in order.
        expect(rows.map((r) => r[0])).toEqual(expectedHeaders);
        for (const row of rows) {
          expect(row).toHaveLength(7);
          expect(['Mandatory', 'Optional']).toContain(row[3]);
          // Every field is documented: scope, valid range and purpose non-empty.
          expect(row[1].length).toBeGreaterThan(0); // scope
          expect(row[4].length).toBeGreaterThan(0); // valid range
          expect(row[5].length).toBeGreaterThan(0); // purpose
        }
      });

      it('field-doc tooltip purposes match the description file Purpose column', () => {
        const purposes = getInventoryFieldPurposes(engine);
        const rows = buildInventoryTemplateDescriptionCsv(engine)
          .split(/\r?\n/)
          .filter((l) => l.length > 0)
          .slice(1)
          .map(splitCsvLine);
        // Every documented field is exposed by field name with identical text.
        for (const [header, def] of Object.entries(defs) as [
          string,
          { fieldName: string },
        ][]) {
          const row = rows.find((r) => r[0] === header)!;
          const purposeCell = row[5];
          expect(purposes[def.fieldName]).toBe(purposeCell);
        }
      });

      it('has distinct download file names', () => {
        expect(INVENTORY_TEMPLATE_FILENAMES[engine].template).toMatch(/\.csv$/);
        expect(INVENTORY_TEMPLATE_FILENAMES[engine].description).toMatch(
          /\.csv$/,
        );
        expect(INVENTORY_TEMPLATE_FILENAMES[engine].template).not.toEqual(
          INVENTORY_TEMPLATE_FILENAMES[engine].description,
        );
      });
    });
  }

  it('Oracle and SQL Server templates differ', () => {
    expect(buildInventoryTemplateCsv('oracle')).not.toEqual(
      buildInventoryTemplateCsv('sqlserver'),
    );
  });

  it('SQL Server template triggers the SQL-Server upload parser path', () => {
    // discovery.parseInventoryCsv routes to the SQL Server parser when any
    // header matches /^sql\s*server/i — the template must satisfy that.
    const headers = splitCsvLine(
      buildInventoryTemplateCsv('sqlserver').split(/\r?\n/)[0],
    );
    expect(headers.some((h) => /^sql\s*server/i.test(h))).toBe(true);
  });
});
