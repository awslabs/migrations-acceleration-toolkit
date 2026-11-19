/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { LOG_BACKUP_FOLDER } from './native-backup-layout.js';
import {
  assertSafePlan,
  backupLocation,
  locationSeparator,
  stripeDevices,
} from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import { databaseNameLiteral, safeSqlString } from './tsql-literals.js';
import { markerRows, markerRowSql, singleLineSql } from './marker-rows.js';

const LOG_BACKUP_MARKER = 'MAT_LOG_BACKUP:';
export const TZ_OFFSET_MINUTES_SQL = 'DATEPART(TZOFFSET, SYSDATETIMEOFFSET())';
/** How far back to look for log backups something other than MAT took. */
export const OTHER_LOG_BACKUPS_DAYS = 7;
/** The step of Set up the servers that has them turned off. */
export const OTHER_LOG_BACKUPS_STEP = 'Turn off the other log backups';
const OTHER_LOG_BACKUPS_SINCE_SQL = `DATEADD(day, -${OTHER_LOG_BACKUPS_DAYS}, GETDATE())`;

export interface ILogBackup {
  readonly databaseName: string;
  readonly finishedAt: string;
  readonly userName: string;
  readonly software: string;
  readonly device: string;
}

export function buildRecentLogBackupsSql(databaseNames: string[]): string {
  const names = databaseNames.map(databaseNameLiteral).join(', ');
  return [
    'SET NOCOUNT ON;',
    // A COPY_ONLY log backup leaves the chain as it is.
    ...logBackupRowsSql(
      `${names ? `b.database_name IN (${names})` : '1 = 0'} AND b.is_copy_only = 0 AND b.backup_finish_date > ${OTHER_LOG_BACKUPS_SINCE_SQL}`,
    ),
  ].join('\n');
}

/**
 * The regular log backups that hold log written after MAT's latest full
 * backup, which a restore of that full backup needs.
 */
export function buildLogBackupsAfterFullSql(
  plan: IServerBackupPlan,
  databaseName: string,
): string {
  const name = databaseNameLiteral(databaseName);
  return [
    'SET NOCOUNT ON;',
    `DECLARE @full_last_lsn numeric(25, 0) = (${latestMatFullBackupSql(plan, databaseName, 'b.last_lsn')});`,
    ...logBackupRowsSql(
      `b.database_name = ${name} AND b.is_copy_only = 0 AND b.last_lsn > @full_last_lsn`,
    ),
  ].join('\n');
}

function logBackupRowsSql(condition: string): string[] {
  return [
    `SELECT ${markerRowSql(LOG_BACKUP_MARKER, [
      'b.database_name',
      `CONVERT(varchar(19), ${backupsetUtcSql('b.backup_finish_date')}, 126)`,
      singleLineSql('b.user_name'),
      singleLineSql('m.software_name'),
      singleLineSql('MIN(f.physical_device_name)'),
    ])}`,
    'FROM msdb.dbo.backupset b',
    'JOIN msdb.dbo.backupmediaset m ON m.media_set_id = b.media_set_id',
    'JOIN msdb.dbo.backupmediafamily f ON f.media_set_id = b.media_set_id',
    `WHERE b.type = 'L' AND ${condition}`,
    'GROUP BY b.backup_set_id, b.database_name, b.backup_finish_date, b.time_zone, b.user_name, m.software_name',
    'ORDER BY b.backup_finish_date;',
  ];
}

/** Another full backup of the database may have finished after MAT's. */
export function latestMatFullBackupSql(
  plan: IServerBackupPlan,
  databaseName: string,
  column: string,
): string {
  const [firstStripe] = stripeDevices(plan, databaseName);
  return [
    `SELECT TOP 1 ${column} FROM msdb.dbo.backupset b`,
    `WHERE b.database_name = ${databaseNameLiteral(databaseName)} AND b.type = 'D'`,
    `AND EXISTS (SELECT 1 FROM msdb.dbo.backupmediafamily f WHERE f.media_set_id = b.media_set_id AND f.physical_device_name = ${safeSqlString(firstStripe)})`,
    'ORDER BY b.backup_set_id DESC',
  ].join('\n');
}

/** msdb records the offset each backup started at, in quarter hours, or 127 if unknown. */
export function backupsetUtcSql(column: string): string {
  return `DATEADD(minute, -CASE WHEN b.time_zone = 127 THEN ${TZ_OFFSET_MINUTES_SQL} ELSE b.time_zone * 15 END, ${column})`;
}

export function parseLogBackups(stdout: string): ILogBackup[] {
  return markerRows(stdout, LOG_BACKUP_MARKER, [
    'databaseName',
    'finishedAt',
    'userName',
    'software',
    'device',
  ]).map((row) => ({
    databaseName: row.databaseName,
    finishedAt: `${row.finishedAt}Z`,
    userName: row.userName,
    software: row.software.trim(),
    device: row.device,
  }));
}

/** Who took a log backup, and with what software when msdb says. */
export function backedUpBy({ userName, software }: ILogBackup): string {
  return software ? `${userName} with ${software}` : userName;
}

export function isOwnLogBackup(
  plan: IServerBackupPlan,
  { databaseName, device }: Pick<ILogBackup, 'databaseName' | 'device'>,
): boolean {
  const separator = locationSeparator(plan);
  const folder =
    backupLocation(plan, databaseName, LOG_BACKUP_FOLDER) + separator;
  return separator === '/'
    ? device.startsWith(folder)
    : device.toLowerCase().startsWith(folder.toLowerCase());
}

/** For the DBA to find what else backs up the logs, leaving out MAT's job. */
export function buildOtherLogBackupsSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  const notMats = plan.databaseNames.map((databaseName) => {
    const folder = safeSqlString(
      backupLocation(plan, databaseName, LOG_BACKUP_FOLDER) +
        locationSeparator(plan),
    );
    return `(b.database_name = ${databaseNameLiteral(databaseName)} AND LEFT(f.physical_device_name, LEN(${folder})) <> ${folder})`;
  });
  return [
    'SELECT b.database_name, b.user_name, m.software_name,',
    '  COUNT(DISTINCT b.backup_set_id) AS log_backups, MAX(b.backup_finish_date) AS latest',
    'FROM msdb.dbo.backupset b',
    'JOIN msdb.dbo.backupmediaset m ON m.media_set_id = b.media_set_id',
    'JOIN msdb.dbo.backupmediafamily f ON f.media_set_id = b.media_set_id',
    `WHERE b.type = 'L' AND b.is_copy_only = 0 AND b.backup_finish_date > ${OTHER_LOG_BACKUPS_SINCE_SQL}`,
    `  AND (${notMats.join('\n    OR ') || '1 = 0'})`,
    'GROUP BY b.database_name, b.user_name, m.software_name',
    'ORDER BY b.database_name;',
  ].join('\n');
}
