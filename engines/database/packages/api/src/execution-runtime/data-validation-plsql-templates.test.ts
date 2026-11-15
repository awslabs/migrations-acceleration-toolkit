/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildChecksumSql,
  buildPkIntegritySql,
  buildRestartSequenceSql,
  buildRowCountSql,
  buildSequenceLastNumberSql,
  parseChecksums,
  parseChecksumErrors,
  parsePkIntegrityResults,
  parseRowCounts,
  parseSequenceLastNumbers,
  sequenceRestartValue,
} from './data-validation-plsql-templates.js';

describe('SQL builders', () => {
  it.each([
    ['buildRowCountSql', buildRowCountSql(['SCHEMA1'])],
    ['buildChecksumSql', buildChecksumSql(['SCHEMA1'])],
    ['buildSequenceLastNumberSql', buildSequenceLastNumberSql(['SCHEMA1'])],
    ['buildPkIntegritySql', buildPkIntegritySql(['SCHEMA1'])],
  ])('%s widens LINESIZE so a long marker is not cut', (_name, sql) => {
    // At sqlplus's default 80 columns a marker past it is cut, and the cut
    // can land inside the number the parser reads.
    expect(sql).toContain('SET SERVEROUTPUT ON');
    expect(sql).toContain('SET LINESIZE 32767');
  });

  it('buildRowCountSql embeds the schema owners as an IN-list', () => {
    expect(buildRowCountSql(['SCHEMA1'])).toContain(
      "WHERE owner IN ('SCHEMA1')",
    );
    expect(buildRowCountSql(['SCHEMA1', 'SCHEMA2'])).toContain(
      "WHERE owner IN ('SCHEMA1','SCHEMA2')",
    );
  });

  it('buildRowCountSql qualifies emitted table names with the owner', () => {
    // Two schemas can hold the same table name — an unqualified marker would
    // collapse them into one comparison key and hide a mismatch.
    expect(buildRowCountSql(['SCHEMA1', 'SCHEMA2'])).toContain(
      "'MAT_ROWCOUNT:' || t.owner || '.' || t.table_name",
    );
  });

  it('buildChecksumSql embeds the schema owners', () => {
    expect(buildChecksumSql(['SCHEMA1', 'SCHEMA2'])).toContain(
      "WHERE owner IN ('SCHEMA1','SCHEMA2')",
    );
  });

  it('buildChecksumSql sizes the expression buffer past the SQL VARCHAR2 limit', () => {
    // Each column adds ~26 bytes plus its name, so 4000 ran out at roughly
    // 70-110 columns — reachable in ERP-style wide tables.
    const sql = buildChecksumSql(['SCHEMA1']);
    expect(sql).toContain('v_concat_expr VARCHAR2(32767)');
    expect(sql).not.toContain('VARCHAR2(4000)');
  });

  it('buildChecksumSql distinguishes an over-long expression from other failures', () => {
    const sql = buildChecksumSql(['SCHEMA1']);
    expect(sql).toContain('WHEN VALUE_ERROR THEN');
    expect(sql).toContain("'=EXPR_TOO_LONG'");
    expect(sql).toContain("'=ORA' || SQLCODE");
  });

  it('buildChecksumSql hashes each column by type rather than joining TO_CHAR values', () => {
    // TO_CHAR fails on RAW, ROWID and UROWID (ORA-00932) and on a CLOB over
    // 4000 bytes (ORA-22835), so a single such column left the table
    // unverified (E-6).
    const sql = buildChecksumSql(['SCHEMA1']);
    expect(sql).toContain(
      `'NVL(TO_CHAR(ORA_HASH("' || c.column_name || '")), ''-'')'`,
    );
    expect(sql).not.toContain(
      `'NVL(TO_CHAR("' || c.column_name || '"), ''-'')'`,
    );
    // LOBs are read to the end: a prefix would match a truncated copy.
    expect(sql).toContain("IF c.data_type IN ('CLOB', 'NCLOB', 'BLOB') THEN");
    expect(sql).toContain(
      `RAWTOHEX(DBMS_CRYPTO.HASH("' || c.column_name || '", 3))`,
    );
    // A separator, so `12`+`3` and `1`+`23` do not hash the same.
    expect(sql).toContain(`' || ''|'' || '`);
  });

  it('buildChecksumSql names a type no hash can take instead of failing on ORA-00932', () => {
    const sql = buildChecksumSql(['SCHEMA1']);
    expect(sql).toContain(
      "IF c.data_type IN ('LONG', 'LONG RAW', 'BFILE', 'XMLTYPE') OR c.data_type_mod IS NOT NULL",
    );
    // Object types are refused; collections (VARRAY, nested table) hash.
    expect(sql).toContain(
      "OR (c.data_type_owner IS NOT NULL AND NVL(c.typecode, 'OBJECT') <> 'COLLECTION') THEN",
    );
    expect(sql).toContain("'=UNSUPPORTED_TYPE:' || v_unsupported");
  });

  it('buildChecksumSql names a missing DBMS_CRYPTO grant', () => {
    // Without EXECUTE on DBMS_CRYPTO the statement fails with ORA-00904,
    // which on its own does not say what is missing.
    const sql = buildChecksumSql(['SCHEMA1']);
    expect(sql).toContain('IF SQLCODE = -904 AND v_uses_crypto THEN');
    expect(sql).toContain("'=NO_DBMS_CRYPTO'");
  });

  it("leaves nested tables' storage tables out of the row counts and checksums", () => {
    // Their rows are the parent column's elements, which the parent table's
    // checksum already covers.
    for (const sql of [
      buildRowCountSql(['SCHEMA1']),
      buildChecksumSql(['SCHEMA1']),
    ]) {
      expect(sql).toContain("WHERE owner IN ('SCHEMA1') AND nested = 'NO'");
    }
  });

  it('buildSequenceLastNumberSql prints the increment after last_number', () => {
    expect(buildSequenceLastNumberSql(['SCHEMA1'])).toContain(
      "'=' || s.last_number || ',' || s.increment_by",
    );
  });

  it('buildSequenceLastNumberSql embeds the schema owners', () => {
    expect(buildSequenceLastNumberSql(['SCHEMA1', 'SCHEMA2'])).toContain(
      "WHERE sequence_owner IN ('SCHEMA1','SCHEMA2')",
    );
  });

  it("buildSequenceLastNumberSql leaves identity columns' sequences out", () => {
    // DataPump renames them on the Target, so by name they could only read as
    // missing, and ALTER SEQUENCE refuses them (ORA-32793).
    const sql = buildSequenceLastNumberSql(['SCHEMA1', 'SCHEMA2']);
    expect(sql).toContain(
      "AND (sequence_owner, sequence_name) NOT IN (\n             SELECT owner, sequence_name FROM all_tab_identity_cols WHERE owner IN ('SCHEMA1','SCHEMA2'))",
    );
  });

  it('buildRestartSequenceSql restarts in one statement and stops on an error', () => {
    const sql = buildRestartSequenceSql('SCHEMA1', 'ORDERS_SEQ', 5001n);
    expect(sql).toBe(
      [
        'WHENEVER SQLERROR EXIT FAILURE',
        'ALTER SEQUENCE "SCHEMA1"."ORDERS_SEQ" RESTART START WITH 5001;',
        'EXIT;',
      ].join('\n'),
    );
    // No INCREMENT BY anywhere: the sequence keeps its own.
    expect(sql).not.toContain('INCREMENT BY');
  });

  it('buildRestartSequenceSql writes a START WITH past 2^53 digit for digit', () => {
    expect(
      buildRestartSequenceSql(
        'SCHEMA1',
        'ORDERS_SEQ',
        9999999999999999999999999999n,
      ),
    ).toContain('RESTART START WITH 9999999999999999999999999999;');
  });

  it('buildPkIntegritySql embeds the schema owners', () => {
    expect(buildPkIntegritySql(['SCHEMA1', 'SCHEMA2'])).toContain(
      "WHERE c.owner IN ('SCHEMA1','SCHEMA2')",
    );
  });

  it('rejects an empty schema list rather than emitting IN ()', () => {
    expect(() => buildRowCountSql([])).toThrow(/at least one/);
  });

  it('rejects a schema name that is not a plain Oracle identifier', () => {
    // migrationSchemas is CSV-editable inventory data that lands in a literal
    // IN-list, so anything quote-bearing must not reach the SQL.
    expect(() => buildRowCountSql(["X' OR '1'='1"])).toThrow(
      /Invalid Oracle schema name/,
    );
    expect(() => buildChecksumSql(['SCHEMA1', 'BAD NAME'])).toThrow(
      /Invalid Oracle schema name/,
    );
    expect(() =>
      buildRestartSequenceSql('SCHEMA1', "SEQ'; DROP TABLE T; --", 1n),
    ).toThrow(/Invalid Oracle schema name/);
  });
});

describe('parseRowCounts', () => {
  it('extracts owner-qualified table/count pairs', () => {
    const stdout =
      'MAT_ROWCOUNT:SCHEMA1.ORDERS=1000\nMAT_ROWCOUNT:SCHEMA1.CUSTOMERS=42\n';
    expect(parseRowCounts(stdout)).toEqual([
      { tableName: 'SCHEMA1.ORDERS', count: 1000 },
      { tableName: 'SCHEMA1.CUSTOMERS', count: 42 },
    ]);
  });

  it('returns an empty array when no markers are present', () => {
    expect(parseRowCounts('no markers here')).toEqual([]);
  });
});

describe('parseChecksums', () => {
  it('extracts owner-qualified table/checksum pairs', () => {
    const stdout =
      'MAT_CHECKSUM:SCHEMA1.ORDERS=123456\nMAT_CHECKSUM:SCHEMA2.ORDERS=0\n';
    expect(parseChecksums(stdout)).toEqual([
      { tableName: 'SCHEMA1.ORDERS', checksum: '123456' },
      { tableName: 'SCHEMA2.ORDERS', checksum: '0' },
    ]);
  });

  it('does not read an error line as a checksum', () => {
    // MAT_CHECKSUM_ERROR shares the MAT_CHECKSUM prefix; treating one as a
    // checksum of "EXPR_TOO_LONG" would compare as a value and could match the
    // other side's identical failure.
    const stdout = 'MAT_CHECKSUM_ERROR:SCHEMA1.WIDE=EXPR_TOO_LONG\n';
    expect(parseChecksums(stdout)).toEqual([]);
  });
});

describe('parseChecksumErrors', () => {
  it('extracts the table and the reason', () => {
    const stdout =
      'MAT_CHECKSUM:SCHEMA1.ORDERS=1\n' +
      'MAT_CHECKSUM_ERROR:SCHEMA1.WIDE=EXPR_TOO_LONG\n' +
      'MAT_CHECKSUM_ERROR:SCHEMA1.GONE=ORA-942\n';
    expect(parseChecksumErrors(stdout)).toEqual([
      { tableName: 'SCHEMA1.WIDE', error: 'EXPR_TOO_LONG' },
      { tableName: 'SCHEMA1.GONE', error: 'ORA-942' },
    ]);
  });

  it('reads the older bare form as UNKNOWN', () => {
    expect(parseChecksumErrors('MAT_CHECKSUM_ERROR:SCHEMA1.WIDE\n')).toEqual([
      { tableName: 'SCHEMA1.WIDE', error: 'UNKNOWN' },
    ]);
  });
});

describe('parseSequenceLastNumbers', () => {
  it('extracts owner-qualified sequence/lastNumber pairs', () => {
    const stdout = 'MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=5000,1\n';
    expect(parseSequenceLastNumbers(stdout)).toEqual([
      {
        sequenceName: 'SCHEMA1.ORDERS_SEQ',
        lastNumber: 5000n,
        incrementBy: 1n,
      },
    ]);
  });

  it('keeps a last_number past 2^53 exact', () => {
    // parseInt would read 20261109123456001234 as 20261109123456000000.
    const stdout = 'MAT_SEQUENCE:SCHEMA1.ORDERS_SEQ=20261109123456001234,1\n';
    expect(parseSequenceLastNumbers(stdout)).toEqual([
      {
        sequenceName: 'SCHEMA1.ORDERS_SEQ',
        lastNumber: 20261109123456001234n,
        incrementBy: 1n,
      },
    ]);
  });

  it('reads a descending sequence and one below zero', () => {
    // `=(\d+)` did not match a leading minus, so such a sequence dropped out
    // of the comparison without a word.
    const stdout =
      'MAT_SEQUENCE:S.DOWN_SEQ=980,-1\nMAT_SEQUENCE:S.NEG_SEQ=-21,-1\n';
    expect(parseSequenceLastNumbers(stdout)).toEqual([
      { sequenceName: 'S.DOWN_SEQ', lastNumber: 980n, incrementBy: -1n },
      { sequenceName: 'S.NEG_SEQ', lastNumber: -21n, incrementBy: -1n },
    ]);
  });
});

describe('sequenceRestartValue', () => {
  it.each([
    [100n, 1n, 101n],
    [100n, 5n, 101n],
    [980n, -1n, 979n],
    [-21n, -1n, -22n],
    [-980n, 1n, -979n],
  ])('last_number %s, INCREMENT BY %s restarts at %s', (last, inc, at) => {
    expect(sequenceRestartValue(last, inc)).toBe(at);
  });
});

describe('parsePkIntegrityResults', () => {
  it('extracts owner-qualified table/duplicate/constraint/index tuples', () => {
    const stdout =
      'MAT_PK:SCHEMA1.ORDERS=0,1,1\nMAT_PK:SCHEMA1.CUSTOMERS=2,0,1\n';
    expect(parsePkIntegrityResults(stdout)).toEqual([
      {
        tableName: 'SCHEMA1.ORDERS',
        duplicatePkCount: 0,
        constraintEnabled: true,
        indexValid: true,
      },
      {
        tableName: 'SCHEMA1.CUSTOMERS',
        duplicatePkCount: 2,
        constraintEnabled: false,
        indexValid: true,
      },
    ]);
  });

  it('handles a negative (error) duplicate count', () => {
    const stdout = 'MAT_PK:SCHEMA1.ORDERS=-1,1,0\n';
    expect(parsePkIntegrityResults(stdout)).toEqual([
      {
        tableName: 'SCHEMA1.ORDERS',
        duplicatePkCount: -1,
        constraintEnabled: true,
        indexValid: false,
      },
    ]);
  });
});
