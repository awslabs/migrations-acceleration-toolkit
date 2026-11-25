/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  backupsetUtcSql,
  TZ_OFFSET_MINUTES_SQL,
} from './backup-history-tsql-templates.js';
import {
  FINAL_LOG_BACKUP_SUFFIX,
  LOG_BACKUP_FOLDER,
} from './native-backup-layout.js';
import {
  assertSafePlan,
  backupLocation,
  deviceType,
  locationSeparator,
  transferOptions,
} from './native-backup-locations.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import {
  databaseIdentifier,
  databaseNameLiteral,
  safeSqlString,
} from './tsql-literals.js';
import { markerRows, markerRowSql } from './marker-rows.js';
import { assertProjectName } from './project-scoped-names.js';

const FINAL_LOG_MARKER = 'MAT_FINAL_LOG:';
const WRITE_AFTER_FINAL_LOG_MARKER = 'MAT_WRITE_AFTER_FINAL_LOG:';
const FAILED_LOG_BACKUPS_STEP = 'Fail the job if a log backup failed';
const UTC_TIMESTAMP_SQL =
  "REPLACE(REPLACE(REPLACE(REPLACE(CONVERT(varchar(23), SYSUTCDATETIME(), 121), '-', ''), ' ', ''), ':', ''), '.', '')";

/** A log backup by MAT's job, MAT's final one, or the final one the DBA takes. */
type LogBackupKind = 'job' | 'final' | 'manual-final';

export const NO_LOG_CHAIN_FIX =
  'Check that its recovery model is still FULL and that its full backup ran; if either is not so, back it up and restore it again.';

export interface IFinalLogBackup {
  readonly device: string;
}

interface IWriteAfterFinalLog {
  readonly writtenAt: string;
  readonly finalLogStartedAt: string;
}

export function logBackupJobName(projectName: string): string {
  assertProjectName(projectName, 'the log backup job name');
  return `MAT log backups ${projectName}`;
}

/** Where the database's next log backup starts; NULL until its log chain has started. */
export function lastLogBackupLsnSql(databaseName: string): string {
  return `(SELECT last_log_backup_lsn FROM sys.database_recovery_status WHERE database_id = DB_ID(${databaseNameLiteral(databaseName)}))`;
}

/** For the DBA, once the applications have stopped: a batch per database. */
export function buildManualFinalLogBackupSql(plan: IServerBackupPlan): string {
  return plan.databaseNames
    .flatMap((databaseName) => [
      buildLogBackupSql(plan, databaseName, 'manual-final'),
      'GO',
    ])
    .join('\n');
}

function buildLogBackupSql(
  plan: IServerBackupPlan,
  databaseName: string,
  kind: LogBackupKind,
): string {
  assertSafePlan(plan);
  // SQL Server cannot back up the log of a database whose log chain has not
  // started. The job skips it, rather than failing every run, until the full
  // backup starts it. MAT says so of a final log backup it skipped, and the
  // DBA's fails.
  const withoutLogChain =
    kind === 'manual-final'
      ? `THROW 50000, ${safeSqlString(`No final log backup of ${databaseName}: its log chain has not started. ${NO_LOG_CHAIN_FIX}`)}, 1;`
      : `PRINT ${safeSqlString(`Skipped ${databaseName}: its log chain has not started yet. The migration's full backup starts it.`)};`;
  return [
    `IF DB_ID(${databaseNameLiteral(databaseName)}) IS NULL THROW 50000, ${safeSqlString(`${databaseName} does not exist on this server.`)}, 1;`,
    `IF ${lastLogBackupLsnSql(databaseName)} IS NOT NULL`,
    `BEGIN ${databaseLogBackupSql(plan, databaseName, kind !== 'job')} END`,
    `ELSE ${withoutLogChain}`,
  ].join(' ');
}

/** Taken once the applications have stopped: the restore must reach its end. */
export function buildFinalLogBackupSql(
  plan: IServerBackupPlan,
  databaseName: string,
): string {
  return [
    'SET NOCOUNT ON;',
    buildLogBackupSql(plan, databaseName, 'final'),
    `SELECT TOP 1 ${markerRowSql(FINAL_LOG_MARKER, ['f.physical_device_name'])}`,
    ...logBackupByDeviceSql('@file'),
    'ORDER BY b.backup_set_id DESC;',
  ].join('\n');
}

export function parseFinalLogBackup(
  stdout: string,
): IFinalLogBackup | undefined {
  const [row] = markerRows(stdout, FINAL_LOG_MARKER, ['device']);
  return row ? { device: row.device } : undefined;
}

/**
 * The latest write to the database, if it came at or after the start of its
 * final log backup, which may not hold it. Both times are the server's local
 * time, so they are compared as they are.
 */
export function buildWriteAfterFinalLogSql(
  databaseName: string,
  { device }: IFinalLogBackup,
): string {
  return [
    'SET NOCOUNT ON;',
    `SELECT ${markerRowSql(WRITE_AFTER_FINAL_LOG_MARKER, [
      `CONVERT(varchar(19), DATEADD(minute, -${TZ_OFFSET_MINUTES_SQL}, w.last_write), 126)`,
      `CONVERT(varchar(19), ${backupsetUtcSql('b.backup_start_date')}, 126)`,
    ])}`,
    ...logBackupByDeviceSql(safeSqlString(device), [
      `CROSS JOIN (SELECT MAX(last_user_update) AS last_write FROM sys.dm_db_index_usage_stats WHERE database_id = DB_ID(${databaseNameLiteral(databaseName)})) w`,
    ]),
    'AND w.last_write >= b.backup_start_date;',
  ].join('\n');
}

export function parseWriteAfterFinalLog(
  stdout: string,
): IWriteAfterFinalLog | undefined {
  const [row] = markerRows(stdout, WRITE_AFTER_FINAL_LOG_MARKER, [
    'writtenAt',
    'finalLogStartedAt',
  ]);
  return row
    ? {
        writtenAt: `${row.writtenAt}Z`,
        finalLogStartedAt: `${row.finalLogStartedAt}Z`,
      }
    : undefined;
}

function logBackupByDeviceSql(device: string, joins: string[] = []): string[] {
  return [
    'FROM msdb.dbo.backupset b',
    'JOIN msdb.dbo.backupmediafamily f ON f.media_set_id = b.media_set_id',
    ...joins,
    `WHERE b.type = 'L' AND f.physical_device_name = ${device}`,
  ];
}

function databaseLogBackupSql(
  plan: IServerBackupPlan,
  databaseName: string,
  final: boolean,
): string {
  const filePrefix = `${backupLocation(plan, databaseName, LOG_BACKUP_FOLDER)}${locationSeparator(plan)}${databaseName}_`;
  const options = ['CHECKSUM', ...transferOptions(plan)];
  // The name ends with the LSN the backup starts at, which is where the
  // previous one ended, so the logs can be put in order from S3 alone. A log
  // backup started while another runs waits for it, so MAT's log backups of a
  // database take turns: otherwise the later one would be named with the LSN
  // the earlier one starts at.
  const firstLsn = lastLogBackupLsnSql(databaseName);
  const releaseTurn = releaseTurnSql(databaseName);
  const backup = [
    `DECLARE @file nvarchar(4000) = ${safeSqlString(filePrefix)} + ${UTC_TIMESTAMP_SQL} + N'_' + CONVERT(nvarchar(25), ${firstLsn}) + N'${final ? FINAL_LOG_BACKUP_SUFFIX : ''}.trn';`,
    `BACKUP LOG ${databaseIdentifier(databaseName)} TO ${deviceType(plan)} = @file WITH ${options.join(', ')};`,
  ].join(' ');
  return [
    `DECLARE @turn int; EXEC @turn = master.sys.sp_getapplock @Resource = ${turnResource(databaseName)}, @LockMode = 'Exclusive', @LockOwner = 'Session', @LockTimeout = -1;`,
    `IF @turn < 0 THROW 50000, ${safeSqlString(`MAT could not wait for its other log backup of ${databaseName} to finish.`)}, 1;`,
    // MAT deletes the job before the final log backups. A run of it already
    // waiting for its turn would otherwise back up after the final one.
    final
      ? `${viewServerStateRefusalSql(databaseName)} ${openWriteRefusalSql(databaseName)} ${memoryOptimizedRefusalSql(databaseName)} ${backup}`
      : `IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs_view WHERE name = ${safeSqlString(logBackupJobName(plan.projectName))}) BEGIN ${backup} END ELSE PRINT ${safeSqlString(`Skipped ${databaseName}: MAT is taking its final log backup.`)};`,
    releaseTurn,
  ].join(' ');
}

/** The application lock that has MAT's log backups of a database take turns. */
function turnResource(databaseName: string): string {
  return safeSqlString(`MAT log backups of ${databaseName}`);
}

function releaseTurnSql(databaseName: string): string {
  return `EXEC master.sys.sp_releaseapplock @Resource = ${turnResource(databaseName)}, @LockOwner = 'Session';`;
}

/**
 * The database a check reads: one by its name, or, in the pre-flight's query
 * over sys.databases `d`, each database it joins.
 */
export type CheckedDatabase =
  | { readonly databaseName: string }
  | 'd.database_id';

function databaseIdSql(database: CheckedDatabase): string {
  if (database === 'd.database_id') return database;
  if (typeof database?.databaseName !== 'string') {
    throw new Error(
      `MAT checks only a database it names, or the pre-flight's d.database_id, not ${JSON.stringify(database)}.`,
    );
  }
  return `DB_ID(${databaseNameLiteral(database.databaseName)})`;
}

/**
 * The other sessions with a transaction open that wrote to the database, as
 * `53, 61`; NULL when there are none. Needs VIEW SERVER STATE.
 */
export function openWritersSql(database: CheckedDatabase): string {
  return [
    `STUFF((SELECT N', ' + CONVERT(nvarchar(10), st.session_id)`,
    'FROM sys.dm_tran_database_transactions dt JOIN sys.dm_tran_session_transactions st ON st.transaction_id = dt.transaction_id',
    `WHERE dt.database_id = ${databaseIdSql(database)} AND dt.database_transaction_type = 1 AND dt.database_transaction_log_record_count > 0 AND st.session_id <> @@SPID`,
    "FOR XML PATH('')), 1, 2, N'')",
  ].join(' ');
}

/** The other user sessions connected to the database. */
export function otherSessionsSql(database: CheckedDatabase): string {
  return `(SELECT COUNT(*) FROM sys.dm_exec_sessions s WHERE s.database_id = ${databaseIdSql(database)} AND s.is_user_process = 1 AND s.session_id <> @@SPID)`;
}

/** The memory-optimized filegroups of the database named, or of the one the batch runs in. */
export function memoryOptimizedFilegroupsSql(
  database: { readonly databaseName: string } | 'current database',
): string {
  if (
    database !== 'current database' &&
    typeof database?.databaseName !== 'string'
  ) {
    throw new Error(
      `MAT reads the filegroups only of a database it names, or of the current one, not ${JSON.stringify(database)}.`,
    );
  }
  const catalog =
    database === 'current database'
      ? ''
      : `${databaseIdentifier(database.databaseName)}.`;
  return `(SELECT COUNT(*) FROM ${catalog}sys.filegroups WHERE type = 'FX')`;
}

/**
 * Why a database with a memory-optimized filegroup has its final log backup
 * refused while `otherSessions` are connected, and what to do, before or after
 * the log backup job has been removed. A write to a memory-optimized table is
 * logged only at its commit, and sys.dm_db_index_usage_stats leaves its
 * indexes out, so neither write check sees one.
 */
export function memoryOptimizedRefusal(
  otherSessions: string,
  database: string,
  {
    jobRemoved,
    filegroupsUnread = false,
  }: { readonly jobRemoved: boolean; readonly filegroupsUnread?: boolean },
): string {
  const connected = filegroupsUnread
    ? `${otherSessions} other session(s) are still connected to ${database}, and MAT could not read its filegroups to tell whether it has a memory-optimized one.`
    : `${otherSessions} other session(s) are still connected to ${database}, which has a memory-optimized filegroup.`;
  const refused = `${connected} A write to a memory-optimized table shows in no check, neither open as its final log backup starts nor made once it has, so that backup is taken only once nothing else is connected.`;
  return jobRemoved
    ? `${refused} The log backup job is already removed, so no log backups of it run until then: close those sessions, or make it read-only, then take the final log backup again promptly.`
    : `${refused} Close those sessions, or make it read-only, then retry this step. MAT keeps its log backup job until then.`;
}

/**
 * Why a database's final log backup is refused when the login taking it lacks
 * VIEW SERVER STATE: it then sees only its own session, so the checks for
 * other sessions and their open transactions would find nothing.
 */
export function viewServerStateRefusal(database: string): string {
  return `The login taking the final log backup of ${database} does not have VIEW SERVER STATE, so it sees no other session, and the checks for one still connected or writing to ${database} would pass whatever is there. The log backup job is already removed, so no log backups of it run until its final log backup is taken: grant the login VIEW SERVER STATE, as the setup script does for MAT's, then take the final log backup again promptly.`;
}

function viewServerStateRefusalSql(databaseName: string): string {
  return [
    "IF ISNULL(HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE'), 0) = 0",
    `BEGIN ${releaseTurnSql(databaseName)}`,
    `THROW 50000, ${safeSqlString(viewServerStateRefusal(databaseName))}, 1; END`,
  ].join(' ');
}

/** The two parts of `refusal` around the text that SQL fills in. */
function aroundSqlValue(refusal: (value: string) => string): [string, string] {
  const slot = '\u0000';
  const parts = refusal(slot).split(slot);
  if (parts.length !== 2) {
    throw new Error('A refusal must take the value SQL fills in exactly once.');
  }
  return [parts[0], parts[1]];
}

function memoryOptimizedRefusalSql(databaseName: string): string {
  const [before, after] = aroundSqlValue((otherSessions) =>
    memoryOptimizedRefusal(otherSessions, databaseName, { jobRemoved: true }),
  );
  return [
    `DECLARE @connected int = ${otherSessionsSql({ databaseName })};`,
    `IF @connected > 0 AND ${memoryOptimizedFilegroupsSql({ databaseName })} > 0 BEGIN ${releaseTurnSql(databaseName)}`,
    `DECLARE @connectedRefusal nvarchar(2048) = ${safeSqlString(before)} + CONVERT(nvarchar(10), @connected) + ${safeSqlString(after)};`,
    'THROW 50000, @connectedRefusal, 1; END',
  ].join(' ');
}

/**
 * Why a database's final log backup is refused while `sessions` have a
 * transaction open that wrote to it, and what to do, before or after the log
 * backup job has been removed.
 */
export function openWriteRefusal(
  sessions: string,
  database: string,
  { jobRemoved }: { readonly jobRemoved: boolean },
): string {
  const refused = `Session(s) ${sessions} have a transaction open that wrote to ${database}, which the restore would roll back if its final log were backed up now.`;
  return jobRemoved
    ? `${refused} The log backup job is already removed, so no log backups of it run until its final log backup is taken: let the transaction commit, or stop it, then take the final log backup again promptly.`
    : `${refused} Let them commit, or stop them, then retry this step. MAT keeps its log backup job until then.`;
}

/**
 * A transaction open as the final log backup starts, and committed after it,
 * is not in it, and RDS rolls it back when the restore finishes. Its last
 * write can come before the backup started, where the check for writes after
 * it does not look.
 */
function openWriteRefusalSql(databaseName: string): string {
  const [beforeSessions, afterSessions] = aroundSqlValue((sessions) =>
    openWriteRefusal(sessions, databaseName, { jobRemoved: true }),
  );
  return [
    `DECLARE @openWriters nvarchar(2048) = ${openWritersSql({ databaseName })};`,
    `IF @openWriters IS NOT NULL BEGIN ${releaseTurnSql(databaseName)}`,
    `DECLARE @refusal nvarchar(2048) = ${safeSqlString(beforeSessions)} + @openWriters + ${safeSqlString(afterSessions)};`,
    'THROW 50000, @refusal, 1; END',
  ].join(' ');
}

export function buildLogBackupJobSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  const job = safeSqlString(logBackupJobName(plan.projectName));
  const addStep = (name: string, command: string, onFinish: string) =>
    `EXEC dbo.sp_add_jobstep @job_name = ${job}, @step_name = ${safeSqlString(name)}, @subsystem = N'TSQL', @database_name = N'master', ${onFinish}, @command = ${safeSqlString(command)};`;
  return [
    'USE msdb;',
    ...deleteJobSql(job),
    `EXEC dbo.sp_add_job @job_name = ${job}, @description = N'Backs up the transaction logs that MAT ships to RDS.';`,
    ...plan.databaseNames.map((databaseName) =>
      addStep(
        databaseName,
        buildLogBackupSql(plan, databaseName, 'job'),
        '@on_success_action = 3, @on_fail_action = 3',
      ),
    ),
    addStep(
      FAILED_LOG_BACKUPS_STEP,
      failedLogBackupsSql(job),
      '@on_success_action = 1, @on_fail_action = 2',
    ),
    `EXEC dbo.sp_add_jobschedule @job_name = ${job}, @name = ${job}, @freq_type = 4, @freq_interval = 1, @freq_subday_type = 4, @freq_subday_interval = ${plan.logBackupIntervalMinutes};`,
    `EXEC dbo.sp_add_jobserver @job_name = ${job};`,
    'GO',
  ].join('\n');
}

export function buildRemoveLogBackupJobSql(plan: IServerBackupPlan): string {
  assertSafePlan(plan);
  return [
    'USE msdb;',
    ...deleteJobSql(safeSqlString(logBackupJobName(plan.projectName))),
  ].join('\n');
}

function deleteJobSql(job: string): string[] {
  return [
    `IF EXISTS (SELECT 1 FROM dbo.sysjobs_view WHERE name = ${job})`,
    `  EXEC dbo.sp_delete_job @job_name = ${job};`,
  ];
}

function failedLogBackupsSql(job: string): string {
  return [
    'IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobhistory h JOIN msdb.dbo.sysjobs_view j ON j.job_id = h.job_id',
    `WHERE j.name = ${job} AND h.step_id > 0 AND h.run_status = 0`,
    'AND h.instance_id > ISNULL((SELECT MAX(o.instance_id) FROM msdb.dbo.sysjobhistory o WHERE o.job_id = j.job_id AND o.step_id = 0), 0))',
    "THROW 50000, N'A log backup failed. The failed steps of this run in the job history say why.', 1;",
  ].join(' ');
}
