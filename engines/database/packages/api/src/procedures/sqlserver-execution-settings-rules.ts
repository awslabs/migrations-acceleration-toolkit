/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  normalizeTargetPlatform,
  SQLSERVER_NATIVE_BACKUP_RESTORE,
} from '../assessment-workflows/types.js';
import type {
  IConfigureExecutionSettingsOutput,
  IConfigureExecutionSettingsRow,
} from '../schema/configure-execution-settings.js';
import {
  SQLSERVER_EXECUTION_ROUTE,
  type SqlServerPath,
} from '../execution-runtime/sqlserver-execution-route.js';
import {
  listedMigrationDatabases,
  NO_MIGRATION_DATABASES,
} from '../execution-runtime/resolve-record.js';
import { nativeBackupSettings } from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  asSqlServerRecord,
  SQL_SERVER_2022,
} from '../schema/sqlserver-inventory.js';
import type {
  IExecutionSettingsRules,
  ITargetConnectionInputs,
  TargetConnection,
} from './execution-settings-rules.js';
import { resolveMigrationStrategy } from './engine-profiles.js';

export function usesNativeBackup(record: {
  recMigrationStrategy?: string;
}): boolean {
  return record.recMigrationStrategy === SQLSERVER_NATIVE_BACKUP_RESTORE;
}

/** MAT restores with the `rds_restore_*` procedures of Amazon RDS. */
export const NATIVE_BACKUP_NEEDS_RDS =
  "MAT restores native backups with Amazon RDS's own restore procedures, which RDS Custom doesn't have. Choose another migration strategy, or Amazon RDS as the target platform, in Review recommended migration";

/** Refused at Data Migration Settings submit and at Generate IaC, reading a
 * blank strategy as Generate IaC builds it. */
export function restoresNativeBackupOnRdsCustom(record: {
  sourceEngine?: string;
  recTargetPlatform?: string;
  recMigrationStrategy?: string;
}): boolean {
  return (
    normalizeTargetPlatform(record.recTargetPlatform ?? '')?.target ===
      'rds-custom' &&
    usesNativeBackup({ recMigrationStrategy: resolveMigrationStrategy(record) })
  );
}

/**
 * Targets on RDS, whose subnets the peering commands route.
 *
 * Normalized rather than compared literally: `recTargetPlatform` is
 * platform-only since the platform/license split, so the combined values this
 * used to list (`rds-li`, `rds-byol`) no longer appear on a freshly assessed
 * record — matching on them sent every RDS target to `peering-by-hand`.
 * Records assessed before the split still carry them, which is what
 * `normalizeTargetPlatform` is for.
 */
function routedByPeeringCommands(recTargetPlatform?: string): boolean {
  // A missing platform is RDS, as Generate IaC reads it.
  if (!recTargetPlatform) return true;
  return normalizeTargetPlatform(recTargetPlatform)?.target === 'rds';
}

/** MAT restores the backups into it: through its VPN from a laptop, over a peering of MAT's VPC in AWS. */
function targetConnection(
  record: ITargetConnectionInputs,
  inAws: boolean,
): TargetConnection {
  if (!usesNativeBackup(record)) return 'none';
  if (!inAws) return 'client-vpn';
  return routedByPeeringCommands(record.recTargetPlatform)
    ? 'peering'
    : 'peering-by-hand';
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
  targetConnection,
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
      refusal: `${NATIVE_BACKUP_NEEDS_RDS}. Native backup and restore onto RDS Custom is recommended for`,
      breaks: ({ record }) => restoresNativeBackupOnRdsCustom(record),
    },
    {
      refusal: `${NO_MIGRATION_DATABASES} No Migration Databases are listed for`,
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
