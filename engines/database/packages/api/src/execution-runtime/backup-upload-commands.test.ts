/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildAbortUploadCommand,
  buildLogUploadCommand,
  buildUploadCommands,
} from './backup-upload-commands.js';
import { BACKUP_PLAN as plan } from './native-backup-plan.test-support.js';

const breakOut = 'x" & del /q C:\\* & "';

describe('buildUploadCommands', () => {
  const windows = {
    ...plan,
    backupFolder: 'D:\\SQL Backups',
    databaseNames: ['Sales Archive'],
  };
  const linux = {
    ...plan,
    backupFolder: '/var/opt/mssql/backup (mat)',
    databaseNames: ['Sales Archive'],
  };

  // forfiles counts whole days: /d -1 would delete a log from just before midnight not yet uploaded.
  it.each([
    ['Windows', windows, '/d -2'],
    ['Linux', linux, '-mtime +0'],
  ])(
    'quotes every path on %s, mirrors the full folder, keeps every log in S3, and deletes a log only once it uploaded and is over a day old',
    (_, uploadPlan, age) => {
      const commands = buildUploadCommands(uploadPlan);
      const [full, logs] = commands.split('\n');
      const [logUpload, ...logDeletion] = logs.split(' && ');

      expect(commands.match(/Sales Archive/g)).toHaveLength(5);
      expect(commands.match(/"[^"]*Sales Archive[^"]*"/g)).toHaveLength(5);
      expect(full).toContain('--delete');
      expect(logUpload).not.toContain('--delete');
      expect(logDeletion.join(' && ')).toContain(age);
    },
  );

  // forfiles takes no UNC path, and the 2>nul that hides "no file matched" hides that too.
  it.each([
    ['a drive', 'D:\\SQL Backups'],
    ['a share', '\\\\nas01\\sqlbackups'],
  ])(
    'deletes the old logs of a Windows folder on %s from inside it',
    (_, backupFolder) => {
      const [, logs] = buildUploadCommands({ ...windows, backupFolder }).split(
        '\n',
      );

      expect(logs).toContain(
        ` && pushd "${backupFolder}\\Sales Archive\\logs" && ((forfiles /m *.trn /d -2 /c "cmd /c del @path" 2>nul || ver >nul) & popd)`,
      );
    },
  );

  // Taken for the other system, its old logs would never be deleted.
  it.each([
    ['a Windows folder written with /', 'C:/Backups'],
    ['a Linux folder written with \\', '/var/opt/mssql/back\\up'],
  ])('refuses %s', (_, backupFolder) => {
    expect(() => buildUploadCommands({ ...plan, backupFolder })).toThrow(
      `"${backupFolder}"`,
    );
  });

  it.each([
    ['database name', { databaseNames: [breakOut] }],
    ['backup folder', { backupFolder: `D:\\Backups${breakOut}` }],
    ['profile name', { uploadProfile: breakOut }],
    ['role ARN', { uploadRoleArn: breakOut }],
    ['region', { backupTo: 's3' as const, region: `us-east-1${breakOut}` }],
  ])(
    'refuses a %s that would break out of the command or the SQL',
    (_, overrides) => {
      expect(() => buildUploadCommands({ ...plan, ...overrides })).toThrow(
        breakOut,
      );
    },
  );

  it('refuses a log upload for a database name that would break out of the command', () => {
    expect(() => buildLogUploadCommand(plan, breakOut)).toThrow(breakOut);
  });
});

describe('buildAbortUploadCommand', () => {
  it('refuses an upload ID that would break out of the command', () => {
    expect(() =>
      buildAbortUploadCommand(
        plan,
        'Sales',
        'Sales_1.bak',
        `upload-1${breakOut}`,
      ),
    ).toThrow('Sales_1.bak');
  });
});
