/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit tests for the assessment-results CSV export builder.
 *
 * Covers: column selection (engine-specific + recommendations + status +
 * event trail + cost + annotations), value formatting (arrays, event trail,
 * raw numbers), RFC-4180 escaping, and the full CSV assembly with BOM.
 */
import { describe, it, expect } from 'vitest';
import {
  getExportColumns,
  formatCellValue,
  escapeCsvField,
  neutralizeCsvInjection,
  buildAssessmentResultsCsv,
} from './assessment-export';
import type { InventoryRecord } from './inventory-fields';

// A `t` stub that returns the key unchanged (mirrors i18n's missing-key
// behaviour), so getColumnLabel falls back to the raw field key.
const identityT = (key: string) => key;

function oracleRecord(): InventoryRecord {
  return {
    dbIdentifier: 'orcl-db-1',
    sourceEngine: 'oracle',
    tags: ['prod', 'finance'],
    included: true,
    recInstanceType: 'db.r6i.large',
    recPricingYearlyUSD: 12345.67,
    recStorageYearlyUSD: 890.12,
    assessmentStatus: 'success',
    assessmentStatusReason: '',
    assessmentEventTrail: ['Chose db.r6i.large', 'Applied gp3 baseline'],
  } as unknown as InventoryRecord;
}

describe('getExportColumns', () => {
  it('includes inventory, recommendation, cost, status and event-trail columns', () => {
    const cols = getExportColumns([oracleRecord()], 'oracle');
    expect(cols).toContain('dbIdentifier');
    expect(cols).toContain('recInstanceType');
    expect(cols).toContain('recPricingYearlyUSD'); // cost
    expect(cols).toContain('recStorageYearlyUSD'); // cost
    expect(cols).toContain('assessmentStatus');
    expect(cols).toContain('assessmentStatusReason');
    expect(cols).toContain('assessmentEventTrail');
    expect(cols).toContain('tags');
  });

  it('puts dbIdentifier first and tags last', () => {
    const cols = getExportColumns([oracleRecord()], 'oracle');
    expect(cols[0]).toBe('dbIdentifier');
    expect(cols[cols.length - 1]).toBe('tags');
  });

  it('excludes the included flag', () => {
    const cols = getExportColumns([oracleRecord()], 'oracle');
    expect(cols).not.toContain('included');
  });

  it('orders status columns before recommendation columns (assessment-table order)', () => {
    const cols = getExportColumns([oracleRecord()], 'oracle');
    expect(cols.indexOf('assessmentStatus')).toBeLessThan(
      cols.indexOf('recTargetPlatform'),
    );
    // recommendation columns keep RECOMMENDATION_COLUMNS order
    expect(cols.indexOf('recTargetPlatform')).toBeLessThan(
      cols.indexOf('recInstanceType'),
    );
  });

  it('orders inventory inputs before the assessment/status block', () => {
    const cols = getExportColumns([oracleRecord()], 'oracle');
    // dbEngineVersion is an inventory input; it must precede status/recs
    expect(cols.indexOf('dbEngineVersion')).toBeGreaterThan(0);
    expect(cols.indexOf('dbEngineVersion')).toBeLessThan(
      cols.indexOf('assessmentStatus'),
    );
  });

  it('de-duplicates column keys', () => {
    const cols = getExportColumns([oracleRecord()], 'oracle');
    expect(new Set(cols).size).toBe(cols.length);
  });

  it('appends unknown annotation columns before tags', () => {
    const rec = {
      ...oracleRecord(),
      costCenter: 'CC-42',
    } as unknown as InventoryRecord;
    const cols = getExportColumns([rec], 'oracle');
    expect(cols).toContain('costCenter');
    expect(cols.indexOf('costCenter')).toBeLessThan(cols.indexOf('tags'));
  });
});

describe('formatCellValue', () => {
  it('renders null/undefined as empty string', () => {
    expect(formatCellValue('x', null)).toBe('');
    expect(formatCellValue('x', undefined)).toBe('');
  });

  it('joins the event trail with newlines', () => {
    expect(formatCellValue('assessmentEventTrail', ['a', 'b'])).toBe('a\nb');
  });

  it('joins other list fields with "; "', () => {
    expect(formatCellValue('tags', ['prod', 'finance'])).toBe('prod; finance');
  });

  it('keeps numbers at full precision', () => {
    expect(formatCellValue('recPricingYearlyUSD', 12345.67)).toBe('12345.67');
  });

  it('serialises objects as JSON', () => {
    expect(formatCellValue('x', { a: 1 })).toBe('{"a":1}');
  });
});

describe('neutralizeCsvInjection', () => {
  it('prefixes values starting with formula triggers', () => {
    expect(neutralizeCsvInjection('=cmd|calc')).toBe("'=cmd|calc");
    expect(neutralizeCsvInjection('@SUM(1)')).toBe("'@SUM(1)");
    expect(neutralizeCsvInjection('+1+1')).toBe("'+1+1");
    expect(neutralizeCsvInjection('-1+1')).toBe("'-1+1");
  });

  it('prefixes leading tab / carriage return', () => {
    expect(neutralizeCsvInjection('\t=x')).toBe("'\t=x");
    expect(neutralizeCsvInjection('\r=x')).toBe("'\r=x");
  });

  it('preserves genuine numbers (incl. negative costs)', () => {
    expect(neutralizeCsvInjection('-12.5')).toBe('-12.5');
    expect(neutralizeCsvInjection('+3')).toBe('+3');
    expect(neutralizeCsvInjection('12345.67')).toBe('12345.67');
  });

  it('leaves safe text and empty strings untouched', () => {
    expect(neutralizeCsvInjection('EC2AMAZ-9YSK2PZ')).toBe('EC2AMAZ-9YSK2PZ');
    expect(neutralizeCsvInjection('')).toBe('');
  });
});

describe('escapeCsvField', () => {
  it('neutralizes formula injection then quotes when needed', () => {
    // leading '=' neutralized; embedded comma forces quoting
    expect(escapeCsvField('=cmd,evil')).toBe('"\'=cmd,evil"');
    // leading '@' neutralized, no quoting needed
    expect(escapeCsvField('@evil')).toBe("'@evil");
  });

  it('leaves plain values unquoted', () => {
    expect(escapeCsvField('hello')).toBe('hello');
  });

  it('quotes values containing commas', () => {
    expect(escapeCsvField('a,b')).toBe('"a,b"');
  });

  it('quotes and doubles embedded quotes', () => {
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
  });

  it('quotes values with newlines', () => {
    expect(escapeCsvField('a\nb')).toBe('"a\nb"');
  });
});

describe('buildAssessmentResultsCsv', () => {
  it('starts with a UTF-8 BOM', () => {
    const csv = buildAssessmentResultsCsv(
      [oracleRecord()],
      'oracle',
      identityT,
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
  });

  it('emits a header row plus one row per record', () => {
    const csv = buildAssessmentResultsCsv(
      [oracleRecord(), oracleRecord()],
      'oracle',
      identityT,
    );
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines).toHaveLength(3); // header + 2 rows
  });

  it('includes the cost value and quotes the multi-line event trail', () => {
    const csv = buildAssessmentResultsCsv(
      [oracleRecord()],
      'oracle',
      identityT,
    );
    expect(csv).toContain('12345.67');
    // event trail cell has a newline → must be quoted
    expect(csv).toContain('"Chose db.r6i.large\nApplied gp3 baseline"');
  });

  it('neutralizes formula injection in user-controlled cells', () => {
    const rec = {
      dbIdentifier: '=HYPERLINK("http://evil")',
      sourceEngine: 'oracle',
      tags: ['@SUM(1)'],
      assessmentStatus: 'success',
    } as unknown as InventoryRecord;
    const csv = buildAssessmentResultsCsv([rec], 'oracle', identityT);
    expect(csv).toContain("'=HYPERLINK"); // dbIdentifier neutralized
    expect(csv).toContain("'@SUM(1)"); // tag neutralized
    // the raw formula must NOT appear at a cell boundary (start of field)
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it('works for SQL Server records', () => {
    const rec = {
      dbIdentifier: 'sql-db-1',
      sourceEngine: 'sqlserver',
      recInstanceType: 'db.r6i.xlarge',
      recPricingYearlyUSD: 999.99,
      assessmentStatus: 'success',
      assessmentEventTrail: ['line1'],
    } as unknown as InventoryRecord;
    const csv = buildAssessmentResultsCsv([rec], 'sqlserver', identityT);
    expect(csv).toContain('sql-db-1');
    expect(csv).toContain('999.99');
  });
});

describe('SQL Server unbundled-licensing columns', () => {
  const sqlRecord = () =>
    ({
      dbIdentifier: 'sql-db-1',
      sourceEngine: 'sqlserver',
      recInstanceType: 'db.r7i.xlarge',
      recLicenseYearlyUSD: 5816.64,
      recUnbundledLicensing: true,
      assessmentStatus: 'success',
      assessmentEventTrail: ['line1'],
    }) as unknown as InventoryRecord;

  it('includes recLicenseYearlyUSD and recUnbundledLicensing as recommendation columns', () => {
    const cols = getExportColumns([sqlRecord()], 'sqlserver');
    expect(cols).toContain('recLicenseYearlyUSD');
    expect(cols).toContain('recUnbundledLicensing');
  });

  it('places the license columns right after storage cost, before the pricing totals', () => {
    const cols = getExportColumns([sqlRecord()], 'sqlserver');
    // immediately after recStorageYearlyUSD
    expect(cols.indexOf('recLicenseYearlyUSD')).toBe(
      cols.indexOf('recStorageYearlyUSD') + 1,
    );
    expect(cols.indexOf('recUnbundledLicensing')).toBe(
      cols.indexOf('recLicenseYearlyUSD') + 1,
    );
    // before the on-demand / savings-plan totals
    expect(cols.indexOf('recUnbundledLicensing')).toBeLessThan(
      cols.indexOf('recPricingYearlyUSD'),
    );
    expect(cols.indexOf('recLicenseYearlyUSD')).toBeLessThan(
      cols.indexOf('tags'),
    );
  });

  it('does NOT include the license columns for Oracle', () => {
    const cols = getExportColumns([oracleRecord()], 'oracle');
    expect(cols).not.toContain('recLicenseYearlyUSD');
    expect(cols).not.toContain('recUnbundledLicensing');
  });

  it('emits the license fields once (not duplicated as annotation columns)', () => {
    const cols = getExportColumns([sqlRecord()], 'sqlserver');
    expect(cols.filter((c) => c === 'recLicenseYearlyUSD')).toHaveLength(1);
    expect(cols.filter((c) => c === 'recUnbundledLicensing')).toHaveLength(1);
  });

  it('exports the license cost value in the CSV', () => {
    const csv = buildAssessmentResultsCsv(
      [sqlRecord()],
      'sqlserver',
      identityT,
    );
    expect(csv).toContain('5816.64');
  });
});
