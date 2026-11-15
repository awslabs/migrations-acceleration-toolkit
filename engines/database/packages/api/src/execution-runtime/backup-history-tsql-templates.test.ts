/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildLogBackupsAfterFullSql,
  buildRecentLogBackupsSql,
  isOwnLogBackup,
} from './backup-history-tsql-templates.js';
import {
  BACKUP_PLAN as plan,
  S3_BACKUP_PLAN as s3Plan,
  S3_ENDPOINT as endpoint,
} from './native-backup-plan.test-support.js';

describe('log backup history', () => {
  it.each([
    {
      where: 'in its logs folder in S3',
      backupPlan: s3Plan,
      device: `${endpoint}/Sales/logs/Sales_20261026030000000_480.trn`,
      own: true,
    },
    {
      where: 'in another folder in S3',
      backupPlan: s3Plan,
      device: `${endpoint}/Sales/logs-old/Sales_20261026030000000_480.trn`,
      own: false,
    },
    {
      where: 'in its logs folder on Windows, in another case',
      backupPlan: plan,
      device: 'd:\\backups\\sales\\logs\\Sales_20261026030000000_480.trn',
      own: true,
    },
    {
      where: "in another tool's folder",
      backupPlan: plan,
      device: 'D:\\OtherTool\\Sales.trn',
      own: false,
    },
  ])(
    'counts a log backup $where as its own: $own',
    ({ backupPlan, device, own }) => {
      expect(
        isOwnLogBackup(backupPlan, { databaseName: 'Sales', device }),
      ).toBe(own);
    },
  );

  it('counts only regular log backups as breaking the chain MAT restores', () => {
    expect(buildRecentLogBackupsSql(['Sales'])).toContain('b.is_copy_only = 0');
    expect(buildLogBackupsAfterFullSql(plan, 'Sales')).toContain(
      'b.is_copy_only = 0',
    );
  });
});
