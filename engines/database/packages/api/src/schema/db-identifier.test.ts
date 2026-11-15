/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  checkEditedDbIdentifier,
  dbIdentifierInUse,
  normalizeOracleDbIdentifier,
  projectNameClashes,
  sanitizeProjectName,
  normalizeRecordDbIdentifier,
  oracleDbIdentifierProblem,
  PROJECT_NAME_MAX_LENGTH,
  projectNameProblem,
  recordDbIdentifierProblem,
} from './db-identifier.js';
import { buildDumpFileName } from '../execution-runtime/datapump-plsql-templates.js';

describe('oracleDbIdentifierProblem', () => {
  it('accepts names the dump file can carry', () => {
    for (const id of ['ORCLCDB_PDB1', 'orcl', 'PDB1.prod', 'wave-a1', 'A']) {
      expect(oracleDbIdentifierProblem(id), id).toBeUndefined();
    }
  });

  it('refuses a slash left in, and says it becomes an underscore', () => {
    expect(oracleDbIdentifierProblem('ORCLCDB/PDB1')).toContain('ORCLCDB_PDB1');
  });

  it('refuses what a file name or path cannot hold', () => {
    for (const id of ['ORCL CDB', "O'X", '.hidden', '-lead', 'a'.repeat(129)]) {
      expect(oracleDbIdentifierProblem(id), id).toBeDefined();
    }
  });

  it('is the rule the dump file name is built under', () => {
    expect(() => buildDumpFileName('ORCLCDB/PDB1', 'm')).toThrow();
    expect(() => buildDumpFileName('ORCLCDB_PDB1', 'm')).not.toThrow();
  });
});

describe('recordDbIdentifierProblem', () => {
  it('checks Oracle records, including ones with no engine set', () => {
    expect(recordDbIdentifierProblem({ dbIdentifier: 'A/B' })).toBeDefined();
    expect(
      recordDbIdentifierProblem({
        dbIdentifier: 'A/B',
        sourceEngine: 'oracle',
      }),
    ).toBeDefined();
  });

  it('leaves SQL Server records alone', () => {
    expect(
      recordDbIdentifierProblem({
        dbIdentifier: 'HOST\\INSTANCE',
        sourceEngine: 'sqlserver',
      }),
    ).toBeUndefined();
  });
});

describe('normalizeOracleDbIdentifier', () => {
  it('turns every slash into an underscore and leaves the rest', () => {
    expect(normalizeOracleDbIdentifier('ORCLCDB/PDB1')).toBe('ORCLCDB_PDB1');
    expect(normalizeOracleDbIdentifier('A/B/C')).toBe('A_B_C');
    expect(normalizeOracleDbIdentifier("O'X")).toBe("O'X");
  });

  it('leaves a SQL Server record alone', () => {
    const record = { dbIdentifier: 'A/B', sourceEngine: 'sqlserver' };
    expect(normalizeRecordDbIdentifier(record)).toBe(record);
    expect(normalizeRecordDbIdentifier({ dbIdentifier: 'A/B' })).toEqual({
      dbIdentifier: 'A_B',
    });
  });
});

describe('dbIdentifierInUse', () => {
  const records = [{ dbIdentifier: 'A' }, { dbIdentifier: 'B' }];

  it('refuses an identifier another record has', () => {
    expect(dbIdentifierInUse(records, 0, 'B')).toBeDefined();
  });

  it('lets a record keep its own', () => {
    expect(dbIdentifierInUse(records, 0, 'A')).toBeUndefined();
    expect(dbIdentifierInUse(records, 0, 'C')).toBeUndefined();
  });

  it('refuses one that differs only in case or punctuation, naming the AWS resource name they share', () => {
    const pdbs = [{ dbIdentifier: 'ORCLCDB_PDB1' }, { dbIdentifier: 'SALES' }];

    for (const id of ['ORCLCDB-PDB1', 'orclcdb.pdb1', 'OrclCdb_Pdb1']) {
      const problem = dbIdentifierInUse(pdbs, 1, id);
      expect(problem, id).toContain("'orclcdb-pdb1'");
      expect(problem, id).toContain("'ORCLCDB_PDB1'");
    }
    // The record being edited does not clash with itself.
    expect(dbIdentifierInUse(pdbs, 0, 'ORCLCDB-PDB1')).toBeUndefined();
  });
});

describe('checkEditedDbIdentifier', () => {
  const stored = [
    { dbIdentifier: 'ORCLCDB/PDB1' },
    { dbIdentifier: "O'LD" },
    { dbIdentifier: 'SALES_DB' },
    { dbIdentifier: 'SALES-DB' },
  ];

  it('leaves an identifier the edit does not change as stored, whatever the rules now say', () => {
    for (const [index, { dbIdentifier }] of stored.entries()) {
      expect(
        checkEditedDbIdentifier(stored, index, { dbIdentifier, x: 1 }),
        dbIdentifier,
      ).toEqual({ record: { dbIdentifier, x: 1 } });
    }
  });

  it('treats a slash typed over the stored underscore as no change', () => {
    const records = [
      { dbIdentifier: 'ORCLCDB_PDB1' },
      { dbIdentifier: 'ORCLCDB-PDB1' },
    ];

    expect(
      checkEditedDbIdentifier(records, 0, { dbIdentifier: 'ORCLCDB/PDB1' }),
    ).toEqual({ record: { dbIdentifier: 'ORCLCDB_PDB1' } });
  });

  it('replaces the slash of an identifier the edit changes, and checks it', () => {
    expect(
      checkEditedDbIdentifier(stored, 0, { dbIdentifier: 'ORCLCDB/PDB2' }),
    ).toEqual({ record: { dbIdentifier: 'ORCLCDB_PDB2' } });
    expect(
      checkEditedDbIdentifier(stored, 0, { dbIdentifier: 'ORCL PDB2' }).problem,
    ).toMatch(/must be letters, digits/);
    expect(
      checkEditedDbIdentifier(stored, 0, { dbIdentifier: 'sales.db' }).problem,
    ).toMatch(/same AWS resource name 'sales-db'/);
  });

  it('keeps a changed sqlserver identifier as written, but not one another database has', () => {
    const records = [
      { dbIdentifier: 'SQLHOST/A', sourceEngine: 'sqlserver' },
      { dbIdentifier: 'SQLHOST/B', sourceEngine: 'sqlserver' },
    ];

    expect(
      checkEditedDbIdentifier(records, 0, {
        dbIdentifier: 'SQLHOST/C',
        sourceEngine: 'sqlserver',
      }),
    ).toEqual({
      record: { dbIdentifier: 'SQLHOST/C', sourceEngine: 'sqlserver' },
    });
    expect(
      checkEditedDbIdentifier(records, 0, {
        dbIdentifier: 'SQLHOST/B',
        sourceEngine: 'sqlserver',
      }).problem,
    ).toMatch(/already used/);
  });
});

describe('sanitizeProjectName', () => {
  it('maps identifiers differing only in case or punctuation onto one name', () => {
    expect(
      new Set(
        ['ORCLCDB_PDB1', 'ORCLCDB-PDB1', 'orclcdb.pdb1', 'ORCLCDB__PDB1'].map(
          sanitizeProjectName,
        ),
      ),
    ).toEqual(new Set(['orclcdb-pdb1']));
  });
});

describe('projectNameProblem', () => {
  it('accepts a name that starts with a letter and fits the longest stack name', () => {
    expect(projectNameProblem('ORCLCDB_PDB1')).toBeUndefined();
    // A leading underscore is dropped, so the name still starts with a letter.
    expect(projectNameProblem('_ORCL')).toBeUndefined();
    expect(
      projectNameProblem('a'.repeat(PROJECT_NAME_MAX_LENGTH)),
    ).toBeUndefined();
    // `<projectName>-migration-sync` is the longest stack name, capped at 128.
    expect(PROJECT_NAME_MAX_LENGTH + '-migration-sync'.length).toBe(128);
  });

  it('refuses one whose project name starts with a digit, SQL Server or not', () => {
    expect(projectNameProblem('1ORCL')).toMatch(
      /^Database Identifier '1ORCL' gives the project name '1orcl', which does not start with a letter/,
    );
    expect(projectNameProblem('2019HOST\\INST')).toMatch(
      /does not start with a letter/,
    );
  });

  it('refuses one too long for the stack names', () => {
    expect(projectNameProblem('a'.repeat(PROJECT_NAME_MAX_LENGTH + 1))).toMatch(
      /gives a project name of 114 characters/,
    );
  });
});

describe('projectNameClashes', () => {
  it("reports this wave's databases whose name another database of the migration shares", () => {
    const wave = [{ dbIdentifier: 'ORCLCDB_PDB1' }, { dbIdentifier: 'SALES' }];
    const migration = [...wave, { dbIdentifier: 'ORCLCDB-PDB1' }];

    const problems = projectNameClashes(wave, migration);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^Database Identifier 'ORCLCDB_PDB1'/);
    expect(problems[0]).toContain("'ORCLCDB-PDB1'");
  });

  it('does not count one database seen from two scopes as a clash', () => {
    const wave = [{ dbIdentifier: 'ORCLCDB_PDB1' }];

    expect(
      projectNameClashes(wave, [...wave, { dbIdentifier: 'ORCLCDB_PDB1' }]),
    ).toEqual([]);
  });
});
