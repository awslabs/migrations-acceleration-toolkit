/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  backupsetUtcSql,
  latestMatFullBackupSql,
} from './backup-history-tsql-templates.js';
import type { IBackupFile } from './full-backup-store.js';
import { lastLogBackupLsnSql } from './log-backup-tsql-templates.js';
import { FULL_BACKUP_FOLDER } from './native-backup-layout.js';
import {
  assertSafePlan,
  backupLocation,
  deviceType,
  stripeDevices,
  transferOptions,
} from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import { databaseIdentifier, safeSqlString } from './tsql-literals.js';
import { markerRows, markerRowSql } from './marker-rows.js';

const BACKUP_FILE_MARKER = 'MAT_BACKUP_FILE:';
const BACKUP_FINISHED_MARKER = 'MAT_BACKUP_FINISHED:';

/** For the DBA: the backups the server is still taking, full or log. */
export const RUNNING_BACKUPS_SQL =
  "SELECT session_id, command, percent_complete, start_time FROM sys.dm_exec_requests WHERE command LIKE N'BACKUP%';";

interface IFullBackupFiles {
  readonly finishedAt?: string;
  readonly files: IBackupFile[];
}

/**
 * MAT's own is not read back, which would need its login to have CREATE ANY
 * DATABASE: SQL Server checks each page's checksum as it writes it, and RDS
 * checks them again as it restores.
 */
export function buildBackupSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return plan.databaseNames
    .map((databaseName) =>
      [...fullBackupSql(plan, databaseName), 'GO', ''].join('\n'),
    )
    .join('\n');
}

/** For the DBA, as sysadmin: the full backups MAT would take, read back. */
export function buildManualFullBackupSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return plan.databaseNames
    .map((databaseName) =>
      [
        ...fullBackupSql(plan, databaseName),
        ...verifyBackupSql(plan, databaseName),
        'GO',
        '',
      ].join('\n'),
    )
    .join('\n');
}

/**
 * COPY_ONLY, so the base of the database's own differential backups stays
 * where it is. That cannot start a log chain, so a database without one,
 * such as one the setup script switched from SIMPLE, first gets a
 * differential backup to NUL, which starts it, keeps nothing, and leaves the
 * base alone. A database with no base has no differential backups to keep,
 * and gets a regular full backup instead.
 */
function fullBackupSql(
  plan: IServerBackupPlan,
  databaseName: string,
): string[] {
  const noLogChain = `${lastLogBackupLsnSql(databaseName)} IS NULL`;
  const database = databaseIdentifier(databaseName);
  return [
    `IF ${noLogChain} AND EXISTS (SELECT 1 FROM ${database}.sys.database_files WHERE type = 0 AND differential_base_lsn IS NOT NULL)`,
    `  BACKUP DATABASE ${database} TO DISK = N'NUL' WITH DIFFERENTIAL;`,
    `IF ${noLogChain}`,
    backupDatabaseStatement(plan, databaseName, false),
    'ELSE',
    backupDatabaseStatement(plan, databaseName, true),
  ];
}

export function buildFullBackupFilesSql(
  plan: IServerBackupPlan,
  databaseName: string,
): string {
  const finishedAt = markerRowSql(BACKUP_FINISHED_MARKER, [
    `CONVERT(varchar(19), ${backupsetUtcSql('b.backup_finish_date')}, 126)`,
  ]);
  if (plan.backupTo === 's3') {
    return [
      'SET NOCOUNT ON;',
      `${latestMatFullBackupSql(plan, databaseName, finishedAt)};`,
    ].join('\n');
  }
  const listFiles = [
    `SELECT ${markerRowSql(BACKUP_FILE_MARKER, [
      'file_or_directory_name',
      'CONVERT(varchar(20), size_in_bytes)',
    ])}`,
    `FROM sys.dm_os_enumerate_filesystem(${safeSqlString(backupLocation(plan, databaseName, FULL_BACKUP_FOLDER))}, N'*.bak');`,
  ].join(' ');
  return [
    'SET NOCOUNT ON;',
    "IF EXISTS (SELECT 1 FROM sys.all_objects WHERE name = N'dm_os_enumerate_filesystem')",
    `  EXEC (${safeSqlString(listFiles)});`,
    `${latestMatFullBackupSql(plan, databaseName, finishedAt)};`,
  ].join('\n');
}

export function parseFullBackupFiles(stdout: string): IFullBackupFiles {
  const [finished] = markerRows(stdout, BACKUP_FINISHED_MARKER, ['at']);
  return {
    ...(finished ? { finishedAt: `${finished.at}Z` } : {}),
    files: markerRows(stdout, BACKUP_FILE_MARKER, ['name', 'sizeBytes']).map(
      (row) => ({ name: row.name, sizeBytes: Number(row.sizeBytes) }),
    ),
  };
}

function stripeList(plan: IServerBackupPlan, databaseName: string): string {
  return stripeDevices(plan, databaseName)
    .map((device) => `${deviceType(plan)} = ${safeSqlString(device)}`)
    .join(',\n   ');
}

function backupDatabaseStatement(
  plan: IServerBackupPlan,
  databaseName: string,
  copyOnly: boolean,
): string {
  const options = [
    ...(copyOnly ? ['COPY_ONLY'] : []),
    'CHECKSUM',
    ...transferOptions(plan),
    'FORMAT',
    ...(plan.backupTo === 's3' ? [] : ['INIT']),
    'STATS = 10',
  ].join(', ');
  return [
    `BACKUP DATABASE ${databaseIdentifier(databaseName)}`,
    `TO ${stripeList(plan, databaseName)}`,
    `WITH ${options};`,
  ].join('\n');
}

/**
 * The key SQL Server writes to S3 with cannot read the backup back, so a
 * backup to S3 is checked by its checksums alone.
 */
function verifyBackupSql(
  plan: IServerBackupPlan,
  databaseName: string,
): string[] {
  return plan.backupTo === 's3'
    ? []
    : [
        'RESTORE VERIFYONLY',
        `FROM ${stripeList(plan, databaseName)}`,
        'WITH CHECKSUM;',
      ];
}
