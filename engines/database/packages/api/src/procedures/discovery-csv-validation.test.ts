/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import {
  discovery,
  parseInventoryCsv,
  uploadInventoryCsv,
} from './discovery.js';
import {
  TASK_CALLBACK,
  taskCaller,
  useTaskTestEnv,
} from './task-state-store.test-support.js';
import { SQLSERVER_REQUIRED_CSV_HEADERS } from '../schema/sqlserver-inventory.js';
import { listedMigrationDatabases } from '../execution-runtime/resolve-record.js';
import { UpdateInventoryRecordInputSchema } from '../schema/discovery.js';
import { UpdateReviewAssessmentRecordInputSchema } from '../schema/review-assessment.js';
import { UpdateReviewAssessmentIssuesRecordInputSchema } from '../schema/review-assessment-issues.js';
import {
  buildRequiredOnlyCsv,
  sqlServerTypeOf,
} from './discovery.test-support.js';

describe("a SQL Server server's Migration Databases", () => {
  const csvOf = (...rows: Record<string, string>[]) =>
    buildRequiredOnlyCsv(
      SQLSERVER_REQUIRED_CSV_HEADERS,
      sqlServerTypeOf,
      ...rows,
    );

  it('imports a row that says None with no databases, and refuses one left blank', () => {
    const { records, errors } = parseInventoryCsv(
      csvOf(
        {
          'Server Name': 'SRV-A',
          'Migration Databases': 'NONE',
          'Enterprise Level Feature Used': '',
        },
        { 'Server Name': 'SRV-B', 'Migration Databases': 'Sales' },
        { 'Server Name': 'SRV-C', 'Migration Databases': '' },
      ),
    );

    expect(
      records.map((r) => [r.dbIdentifier, listedMigrationDatabases(r)]),
    ).toEqual([
      ['SRV-A', []],
      ['SRV-B', ['Sales']],
    ]);
    expect(errors).toEqual([
      expect.stringMatching(/^Row 4: "SRV-C".*Migration Databases.*None/),
    ]);
  });

  it.each([
    UpdateInventoryRecordInputSchema,
    UpdateReviewAssessmentRecordInputSchema,
    UpdateReviewAssessmentIssuesRecordInputSchema,
  ])('saves an edit of None alone as none, as an upload does (%#)', (input) => {
    const [server] = parseInventoryCsv(
      csvOf({ 'Server Name': 'SRV-A', 'Migration Databases': 'Sales' }),
    ).records;

    const { record } = input.parse({
      token: 'token',
      recordIndex: 0,
      editSection: 'inventory',
      comment: 'assess only',
      record: { ...server, migrationDatabases: ['NONE'] },
    });

    expect(listedMigrationDatabases(record)).toEqual([]);
  });

  describe('in an upload that refuses every row', () => {
    useTaskTestEnv();
    const caller = taskCaller({ init: discovery, upload: uploadInventoryCsv });

    it('names each refused row in a sentence of its own', async () => {
      const token = randomUUID();
      await caller.init({
        token,
        callback: TASK_CALLBACK,
        migrationId: randomUUID(),
        activityId: 'Activity_discovery',
        input: { sourceEngine: 'sqlserver' },
      });

      const message = await caller
        .upload({
          token,
          csvContent: csvOf(
            { 'Server Name': 'SRV-A', 'Migration Databases': '' },
            { 'Server Name': 'SRV-B', 'Migration Databases': '' },
          ),
          fileName: 'servers.csv',
          comment: 'upload',
        })
        .then(
          () => 'not refused',
          (error: Error) => error.message,
        );

      expect(message).toMatch(/"SRV-A".*\. Row 3: "SRV-B"/);
      expect(message).not.toContain('.;');
    });
  });

  it('reports a row with no Server Name only for its name', () => {
    const { records, errors } = parseInventoryCsv(
      csvOf({ 'Server Name': '', 'Migration Databases': '' }),
    );

    expect(records).toEqual([]);
    expect(errors).toEqual([expect.stringContaining('"Server Name"')]);
  });

  it('refuses a CSV without the column', () => {
    const csv = buildRequiredOnlyCsv(
      SQLSERVER_REQUIRED_CSV_HEADERS.filter((h) => h !== 'Migration Databases'),
      sqlServerTypeOf,
    );

    const { records, errors } = parseInventoryCsv(csv);

    expect(records).toEqual([]);
    expect(errors).toEqual([expect.stringContaining('Migration Databases')]);
  });
});
