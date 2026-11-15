/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildServerSetupSql,
  MSDB_HISTORY_TABLES,
} from './backup-setup-tsql-templates.js';
import {
  BACKUP_PLAN as plan,
  S3_BACKUP_PLAN as s3Plan,
  S3_ENDPOINT as endpoint,
} from './native-backup-plan.test-support.js';

describe('buildServerSetupSql', () => {
  it("creates MAT's login only where it is missing, grants it only what it needs, and switches only SIMPLE databases to FULL", () => {
    const lines = buildServerSetupSql(plan).split('\n');
    const lineBefore = (text: string) =>
      lines[lines.findIndex((line) => line.includes(text)) - 1];

    expect(lineBefore('CREATE LOGIN')).toMatch(
      /^IF NOT EXISTS .*server_principals/,
    );
    expect(lineBefore('SET RECOVERY FULL')).toMatch(/= N'SIMPLE'$/);
    const grants = lines.filter((line) => /GRANT|ROLE/i.test(line)).join('\n');
    for (const needed of [
      'VIEW SERVER STATE',
      'SQLAgentUserRole',
      ...MSDB_HISTORY_TABLES,
      'db_backupoperator',
    ]) {
      expect(grants).toContain(needed);
    }
    expect(grants).not.toMatch(/sysadmin|db_owner|CONTROL/i);
  });

  it('has the setup script create or replace the credential for the S3 endpoint instead of the folders', () => {
    const sql = buildServerSetupSql(s3Plan);

    expect(sql).toContain(`ALTER CREDENTIAL [${endpoint}]`);
    expect(sql).toContain(`CREATE CREDENTIAL [${endpoint}]`);
    expect(sql).not.toContain('xp_create_subdir');
  });
});
