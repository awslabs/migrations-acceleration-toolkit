/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { SQLSERVER_NATIVE_BACKUP_RESTORE } from '../assessment-workflows/types.js';
import type {
  IConfigureExecutionSettingsOutput,
  IConfigureExecutionSettingsRow,
} from '../schema/configure-execution-settings.js';
import {
  SQLSERVER_EXECUTION_ROUTE,
  type SqlServerPath,
} from '../execution-runtime/sqlserver-execution-route.js';
import { listedMigrationDatabases } from '../execution-runtime/resolve-record.js';
import { nativeBackupSettings } from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  asSqlServerRecord,
  SQL_SERVER_2022,
} from '../schema/sqlserver-inventory.js';
import type { IExecutionSettingsRules } from './execution-settings-rules.js';

export function usesNativeBackup(record: {
  recMigrationStrategy?: string;
}): boolean {
  return record.recMigrationStrategy === SQLSERVER_NATIVE_BACKUP_RESTORE;
}

/**
 * From the inventory, which may be wrong or incomplete: Check servers asks the
 * source itself before anything is backed up.
 */
function canBackUpToS3(record: IInventoryRecord): boolean {
  const { sqlServerCurrentVersion, sqlServerEditionShort } =
    asSqlServerRecord(record);
  const majorVersion = Number.parseInt(sqlServerCurrentVersion ?? '', 10);
  return (
    (Number.isNaN(majorVersion) || majorVersion >= SQL_SERVER_2022) &&
    sqlServerEditionShort?.trim().toLowerCase() !== 'express'
  );
}

/** The servers MAT restores, those of them it backs up too, those you back
 * up, and those you migrate another way, by the path each takes on the
 * roster. */
function splitServers(
  rows: readonly IConfigureExecutionSettingsRow[],
): Pick<
  IConfigureExecutionSettingsOutput,
  | 'nativeBackupEntityIds'
  | 'automatedEntityIds'
  | 'manualBackupEntityIds'
  | 'otherStrategyEntityIds'
> {
  const serversOn = (...paths: SqlServerPath[]) =>
    rows
      .filter((row) =>
        paths.some(
          (path) =>
            path === SQLSERVER_EXECUTION_ROUTE.pathOf(row, row.executionMode),
        ),
      )
      .map((row) => row.dbIdentifier);
  return {
    nativeBackupEntityIds: serversOn('mat-backs-up', 'you-back-up'),
    automatedEntityIds: serversOn('mat-backs-up'),
    manualBackupEntityIds: serversOn('you-back-up'),
    otherStrategyEntityIds: serversOn('other'),
  };
}

export const SQLSERVER_EXECUTION_SETTINGS_RULES = {
  strategySettings: [
    {
      key: 'nativeBackup',
      name: 'native backup settings',
      usedBy: usesNativeBackup,
      withDefaults: nativeBackupSettings,
    },
  ],
  hybridLockReason: (record) =>
    usesNativeBackup(record)
      ? undefined
      : 'which you migrate yourself: MAT migrates SQL Server by native backup and restore only',
  // The native backups' commands name the bucket and roles the account's
  // stacks hold.
  needsTargetAccountWhenManual: usesNativeBackup,
  // MAT restores the backups into it.
  reachedThroughClientVpn: usesNativeBackup,
  canBackUpToS3,
  saveChecks: [
    {
      refusal:
        'Backing up straight to S3 needs SQL Server 2022 or later, and not Express',
      breaks: ({ record, values }) =>
        values.nativeBackup?.backupTo === 's3' && !canBackUpToS3(record),
    },
  ],
  submitChecks: [
    {
      refusal:
        "Native backup and restore has nothing to migrate on a server whose inventory row lists no Migration Databases, and this migration's inventory can no longer change. To migrate the server, list its databases in its row, or None to only assess it, in a new migration's inventory. No Migration Databases are listed for",
      breaks: ({ record }) =>
        usesNativeBackup(record) &&
        listedMigrationDatabases(record).length === 0,
    },
    {
      refusal: 'Source backup folder is required for',
      breaks: ({ row: { nativeBackup } }) =>
        nativeBackup?.backupTo === 'source-disk' &&
        !nativeBackup.sourceBackupFolder,
    },
  ],
  submitOutput: splitServers,
} satisfies IExecutionSettingsRules;
