/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildAbortUploadCommand,
  buildFullFolderFileRemovalCommand,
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

  it.each([
    ['Windows', windows],
    ['Linux', linux],
  ])(
    'quotes every path on %s, and only copies the backups, deleting none',
    (_, uploadPlan) => {
      const commands = buildUploadCommands(uploadPlan);
      const [full, logs, ...others] = commands.split('\n');

      expect(commands.match(/Sales Archive/g)).toHaveLength(4);
      expect(commands.match(/"[^"]*Sales Archive[^"]*"/g)).toHaveLength(4);
      expect(full).not.toContain('--delete');
      expect(logs).toBe(buildLogUploadCommand(uploadPlan, 'Sales Archive'));
      expect(logs).not.toContain('--delete');
      expect(others).toEqual([]);
    },
  );

  // Taken for the other system, its upload would be a script for the wrong shell.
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

describe('buildFullFolderFileRemovalCommand', () => {
  it.each([
    ['no name', ''],
    ['a name outside the full folder', '../x.bak'],
    ['a name in a folder inside it', 'old/Sales_1.bak'],
  ])('refuses to delete a file with %s', (_, fileName) => {
    expect(() =>
      buildFullFolderFileRemovalCommand(plan, 'Sales', fileName),
    ).toThrow(`"${fileName}" is not the name of a file in`);
  });
});
