/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildBackupPreflightSql,
  buildSourceChecksSql,
  parseBackupPreflight,
} from './backup-preflight-tsql-templates.js';
import { BACKUP_PLAN as plan } from './native-backup-plan.test-support.js';

describe('backup pre-flight', () => {
  // sys.master_files shows MAT's login no rows, so a check there would pass any files.
  it("reads each database's files from its own catalog", () => {
    const sql = buildBackupPreflightSql(['Sales']);

    expect(sql).not.toContain('master_files');
    expect(sql.match(/USE \[Sales\]; SELECT/g)).toHaveLength(2);
  });

  it('fails naming the source secret when the query reports nothing', () => {
    expect(() => parseBackupPreflight('')).toThrow('source secret');
  });
});

describe("the DBA's source checks", () => {
  // An int sum of 8 KB pages overflows past 2 TiB (Msg 8115).
  it("adds up the data files' sizes as bigint", () => {
    expect(buildSourceChecksSql(plan, 15)).toContain(
      'SUM(CAST(size AS bigint)) * 8192',
    );
  });
});
