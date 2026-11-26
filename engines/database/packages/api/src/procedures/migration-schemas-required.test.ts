/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  databasesMissingMigrationSchemas,
  missingMigrationSchemasProblem,
} from './migration-schemas-required.js';

const record = (fields: Partial<IInventoryRecord>) =>
  ({
    dbIdentifier: 'TESTCDB_PDB1',
    included: true,
    recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
    migrationSchemas: [],
    ...fields,
  }) as IInventoryRecord;

describe('databasesMissingMigrationSchemas', () => {
  it('finds a DataPump + DMS database with no migration schemas', () => {
    expect(databasesMissingMigrationSchemas([record({})])).toEqual([
      'TESTCDB_PDB1',
    ]);
  });

  it('treats an absent list as empty', () => {
    expect(
      databasesMissingMigrationSchemas([
        record({ migrationSchemas: undefined }),
      ]),
    ).toEqual(['TESTCDB_PDB1']);
  });

  it('leaves out a database with schemas, one excluded, and one not on DMS', () => {
    expect(
      databasesMissingMigrationSchemas([
        record({ migrationSchemas: ['HR'] }),
        record({ dbIdentifier: 'EXCLUDED', included: false }),
        record({
          dbIdentifier: 'DP_ONLY',
          recMigrationStrategy: 'oracle-data-pump',
        }),
        record({
          dbIdentifier: 'NOT_ASSESSED',
          recMigrationStrategy: undefined,
        }),
      ]),
    ).toEqual([]);
  });
});

describe('missingMigrationSchemasProblem', () => {
  it('names every database and says how to fix them', () => {
    const problem = missingMigrationSchemasProblem([
      record({}),
      record({ dbIdentifier: 'PDB2' }),
    ]);

    expect(problem).toMatch(
      /^Set the migration schemas of TESTCDB_PDB1, PDB2 before finalizing/,
    );
    expect(problem).toContain('They migrate with DataPump + DMS');
    expect(problem).toContain('re-assess');
  });

  it('has nothing to say when none is missing', () => {
    expect(
      missingMigrationSchemasProblem([record({ migrationSchemas: ['HR'] })]),
    ).toBeUndefined();
  });
});
