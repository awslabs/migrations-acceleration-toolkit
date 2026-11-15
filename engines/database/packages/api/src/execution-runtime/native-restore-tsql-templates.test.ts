/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildLatestRestoreTaskSql,
  buildLogRestoreTasksSql,
  buildRestoreLogSql,
  buildStartRestoreSql,
  parseDatabaseState,
  parseRestoreTask,
} from './native-restore-tsql-templates.js';
import { BACKUP_BLOCK_BYTES } from './tsql-literals.js';

describe('restores', () => {
  // RDS failed every small log backup until it was told the block size.
  it.each([
    [
      'full backup',
      buildStartRestoreSql({
        databaseName: 'Sales',
        backupArn: 'arn:aws:s3:::bucket/Sales/full/*',
      }),
    ],
    [
      'log backup',
      buildRestoreLogSql({
        databaseName: 'Sales',
        logArn: 'arn:aws:s3:::bucket/Sales/logs/Sales_1.trn',
      }),
    ],
  ])(
    'restores a %s leaving the database restoring, with the block size MAT backs up with',
    (_, sql) => {
      expect(sql).toContain('@with_norecovery = 1');
      expect(sql).toContain(`@block_size = ${BACKUP_BLOCK_BYTES}`);
    },
  );

  it('reads the newest restore tasks first, finding full restores with and without recovery, which RDS records as different task types', () => {
    expect(buildLatestRestoreTaskSql('Sales')).toMatch(
      /task_type IN \('RESTORE_DB', 'RESTORE_DB_NORECOVERY'\)\nORDER BY task_id DESC/,
    );
    expect(buildLogRestoreTasksSql('Sales')).toContain(
      "task_type IN ('RESTORE_DB_NORECOVERY', 'RESTORE_DB_LOG_NORECOVERY')",
    );
  });

  it('reads the task from padded sqlcmd output', () => {
    const stdout = [
      '',
      '----------------------------------------------',
      'MAT_RESTORE_TASK:42|ERROR||arn:aws:s3:::bucket/Sales/full/*|Aborted the task because of a task failure.   ',
      '',
    ].join('\n');

    expect(parseRestoreTask(stdout)).toEqual({
      taskId: '42',
      lifecycle: 'ERROR',
      s3ObjectArn: 'arn:aws:s3:::bucket/Sales/full/*',
      taskInfo: 'Aborted the task because of a task failure.',
    });
  });

  it('reads the state of a database from padded sqlcmd output', () => {
    expect(parseDatabaseState('MAT_DATABASE_STATE:ONLINE   \n')).toBe('ONLINE');
  });
});
