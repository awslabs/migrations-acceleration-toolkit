/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  normalizeTargetPlatform,
  SQLSERVER_NATIVE_BACKUP_RESTORE,
  type MigrationDecisionOutput,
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
  NO_MIGRATION_DATABASES_LISTED_FOR,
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
import { customerRunsDms, ENGINE_PROFILES } from './engine-profiles.js';
import {
  dmsEndpointDatabaseNames,
  MAX_DMS_ENDPOINT_DATABASES,
  TOO_MANY_DMS_ENDPOINT_DATABASES,
} from './customer-dms.js';

export function usesNativeBackup(record: {
  recMigrationStrategy?: string;
}): boolean {
  return record.recMigrationStrategy === SQLSERVER_NATIVE_BACKUP_RESTORE;
}

export function sqlServerCapabilities(migrationStrategy: string | undefined) {
  return ENGINE_PROFILES.sqlserver.capabilities(
    migrationStrategy as MigrationDecisionOutput,
  );
}

function getsDmsEndpointsPerDatabase(record: IInventoryRecord): boolean {
  return customerRunsDms(sqlServerCapabilities(record.recMigrationStrategy));
}

/** MAT restores each of its databases by name, or builds DMS endpoints for each. */
function needsListedMigrationDatabases(record: IInventoryRecord): boolean {
  return usesNativeBackup(record) || getsDmsEndpointsPerDatabase(record);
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
      refusal: NO_MIGRATION_DATABASES_LISTED_FOR,
      breaks: ({ record }) =>
        needsListedMigrationDatabases(record) &&
        listedMigrationDatabases(record).length === 0,
    },
    {
      refusal: `${TOO_MANY_DMS_ENDPOINT_DATABASES} More than ${MAX_DMS_ENDPOINT_DATABASES} are listed for`,
      breaks: ({ record }) =>
        getsDmsEndpointsPerDatabase(record) &&
        dmsEndpointDatabaseNames(record).length > MAX_DMS_ENDPOINT_DATABASES,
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
