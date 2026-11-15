/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { withCommands } from './failure-markdown.js';
import { markerRows, markerRowSql, singleLineSql } from './marker-rows.js';
import {
  BACKUP_BLOCK_BYTES,
  databaseNameLiteral,
  MAJOR_VERSION_SQL,
  safeSqlString,
} from './tsql-literals.js';

export type RestoreLifecycle =
  | 'CREATED'
  | 'IN_PROGRESS'
  | 'SUCCESS'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED'
  | 'ERROR';

export const PENDING_LIFECYCLES: ReadonlySet<RestoreLifecycle> = new Set([
  'CREATED',
  'IN_PROGRESS',
  'CANCEL_REQUESTED',
]);
export const FAILED_LIFECYCLES: ReadonlySet<RestoreLifecycle> = new Set([
  'ERROR',
  'CANCELLED',
]);
export const FINISHED_LIFECYCLES: ReadonlySet<RestoreLifecycle> = new Set([
  'SUCCESS',
  ...FAILED_LIFECYCLES,
]);

export interface IRestoreTask {
  readonly taskId: string;
  readonly lifecycle: RestoreLifecycle;
  /** RDS's own figure, which reaches 100 a while before the task finishes. */
  readonly percentComplete?: number;
  readonly s3ObjectArn: string;
  readonly taskInfo: string;
}

const RDS_DROP_DATABASE_DOCS =
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.SQLServer.CommonDBATasks.DropMirrorDB.html';
const RESTORE_TASK_MARKER = 'MAT_RESTORE_TASK:';
const DATABASE_STATE_MARKER = 'MAT_DATABASE_STATE:';
const RESTORE_POSITION_MARKER = 'MAT_RESTORE_POSITION:';
const RECENT_LOG_RESTORE_TASKS = 100;
const MAJOR_VERSION_MARKER = 'MAT_MAJOR_VERSION:';

export function dropDatabaseCommand(databaseName: string): string {
  return `EXECUTE msdb.dbo.rds_drop_database ${databaseNameLiteral(databaseName)}`;
}

export function taskStatusCommand(
  of: { readonly databaseName: string } | { readonly taskId: string },
): string {
  const filter =
    'taskId' in of
      ? `@task_id = ${of.taskId}`
      : `@db_name = ${databaseNameLiteral(of.databaseName)}`;
  return `EXECUTE msdb.dbo.rds_task_status ${filter}`;
}

/** A retry looks at the database again, and says what to do if it is still wrong. */
export function finishedInWrongStateMessage(
  state: string | undefined,
  expected: string,
): string {
  return `RDS finished the restore, but the database is ${state ?? 'missing'} on the target, not ${expected}. Retry this step to check it again.`;
}

function finishRestoreCommand(databaseName: string): string {
  return `EXECUTE msdb.dbo.rds_finish_restore @db_name = ${databaseNameLiteral(databaseName)}`;
}

/** A Multi-AZ instance refuses to drop a database until it is online. */
export function dropRestoringDatabase(
  databaseName: string,
  then: string,
): string {
  return withCommands(
    `Drop it, then ${then}. On a Multi-AZ instance, finish its restore first, and if RDS says a restore was interrupted, restore the same backup again before finishing (${RDS_DROP_DATABASE_DOCS}):`,
    [finishRestoreCommand(databaseName), dropDatabaseCommand(databaseName)],
  );
}

/** A server's next step after finding one of its databases online too soon. */
export const START_SERVER_OVER =
  "exclude its server on this step's retry page. Once the wave has ended, re-run it and choose Start over for the server";

/** `then` says how to restore it again from the step that found it online. */
export function onlineBeforeLogsMessage(
  databaseName: string,
  then: string,
): string {
  return withCommands(
    `Already online on the target, so no more log backups can be restored on top of it. Drop it, then ${then}:`,
    [dropDatabaseCommand(databaseName)],
  );
}

/** RDS carries on with a task MAT has stopped waiting for. */
export function unfinishedTaskMessage(
  taskState: string,
  hours: string,
): string {
  return `${taskState} after ${hours}h. Retry this step to wait for it again; MAT does not start another.`;
}

export function buildStartRestoreSql(params: {
  databaseName: string;
  backupArn: string;
}): string {
  return `SET NOCOUNT ON;
EXEC msdb.dbo.rds_restore_database
  @restore_db_name = ${databaseNameLiteral(params.databaseName)},
  @s3_arn_to_restore_from = ${safeSqlString(params.backupArn)},
  @type = N'FULL',
  @with_norecovery = 1,
  @block_size = ${BACKUP_BLOCK_BYTES};`;
}

function selectFirstRow(lineExpression: string, fromClause: string): string {
  return `SET NOCOUNT ON;
SELECT TOP 1 ${lineExpression}
${fromClause};`;
}

export function buildLatestRestoreTaskSql(databaseName: string): string {
  return restoreTasksSql(
    databaseName,
    1,
    "'RESTORE_DB', 'RESTORE_DB_NORECOVERY'",
  );
}

export function buildLatestFinishRestoreTaskSql(databaseName: string): string {
  return restoreTasksSql(databaseName, 1, "'FINISH_RESTORE'");
}

export function buildFinishRestoreSql(databaseName: string): string {
  return `SET NOCOUNT ON;
EXEC msdb.dbo.rds_finish_restore @db_name = ${databaseNameLiteral(databaseName)};`;
}

/** With the full restore the logs were restored on top of. */
export function buildLogRestoreTasksSql(databaseName: string): string {
  return restoreTasksSql(
    databaseName,
    RECENT_LOG_RESTORE_TASKS,
    "'RESTORE_DB_NORECOVERY', 'RESTORE_DB_LOG_NORECOVERY'",
  );
}

function restoreTasksSql(
  databaseName: string,
  count: number,
  taskTypes: string,
): string {
  const task = markerRowSql(RESTORE_TASK_MARKER, [
    'CAST(task_id AS varchar(20))',
    'lifecycle',
    "ISNULL(CAST([% complete] AS varchar(10)), '')",
    "ISNULL(CAST(S3_object_arn AS nvarchar(max)), '')",
    // Read to the end of the line, so it keeps any `|`.
    singleLineSql('CAST(task_info AS nvarchar(max))', { keepBars: true }),
  ]);
  return `SET NOCOUNT ON;
SELECT TOP ${count} ${task}
FROM msdb.dbo.rds_fn_task_status(${databaseNameLiteral(databaseName)}, 0)
WHERE task_type IN (${taskTypes})
ORDER BY task_id DESC;`;
}

export function parseRestoreTask(stdout: string): IRestoreTask | undefined {
  return parseRestoreTasks(stdout)[0];
}

/** Newest first. */
export function parseRestoreTasks(stdout: string): IRestoreTask[] {
  const task = new RegExp(
    `${RESTORE_TASK_MARKER}(?<taskId>\\d+)\\|(?<lifecycle>[A-Z_]+)\\|(?<percentComplete>\\d*)\\|(?<s3ObjectArn>[^|]*)\\|(?<taskInfo>.*)`,
    'g',
  );
  return [...stdout.matchAll(task)].flatMap(({ groups }) =>
    groups
      ? [
          {
            taskId: groups.taskId,
            lifecycle: groups.lifecycle as RestoreLifecycle,
            ...(groups.percentComplete
              ? { percentComplete: Number(groups.percentComplete) }
              : {}),
            s3ObjectArn: groups.s3ObjectArn,
            taskInfo: groups.taskInfo.trim(),
          },
        ]
      : [],
  );
}

export function buildRestoreLogSql(params: {
  databaseName: string;
  logArn: string;
}): string {
  return `SET NOCOUNT ON;
EXEC msdb.dbo.rds_restore_log
  @restore_db_name = ${databaseNameLiteral(params.databaseName)},
  @s3_arn_to_restore_from = ${safeSqlString(params.logArn)},
  @with_norecovery = 1,
  @block_size = ${BACKUP_BLOCK_BYTES};`;
}

export interface IRestorePosition {
  readonly state: string;
  readonly redoStartLsn?: bigint;
}

/**
 * Where a database left restoring is: the LSN the next log backup restored on
 * top of it has to contain.
 */
export function buildRestorePositionSql(databaseName: string): string {
  return selectFirstRow(
    markerRowSql(RESTORE_POSITION_MARKER, [
      'd.state_desc',
      "ISNULL(CONVERT(varchar(25), f.redo_start_lsn), '')",
    ]),
    `FROM sys.databases d
LEFT JOIN sys.master_files f ON f.database_id = d.database_id AND f.file_id = 1
WHERE d.name = ${databaseNameLiteral(databaseName)}`,
  );
}

export function parseRestorePosition(
  stdout: string,
): IRestorePosition | undefined {
  const [position] = markerRows(stdout, RESTORE_POSITION_MARKER, [
    'state',
    'lsn',
  ]);
  if (!position) return undefined;
  const lsn = position.lsn.trim();
  return {
    state: position.state,
    ...(lsn ? { redoStartLsn: BigInt(lsn) } : {}),
  };
}

export function buildDatabaseStateSql(databaseName: string): string {
  return selectFirstRow(
    markerRowSql(DATABASE_STATE_MARKER, ['state_desc']),
    `FROM sys.databases
WHERE name = ${databaseNameLiteral(databaseName)}`,
  );
}

export function buildMajorVersionSql(): string {
  return `SET NOCOUNT ON;
SELECT ${markerRowSql(MAJOR_VERSION_MARKER, [MAJOR_VERSION_SQL])};`;
}

export function parseMajorVersion(stdout: string): number | undefined {
  const version = markerRows(stdout, MAJOR_VERSION_MARKER, [
    'version',
  ])[0]?.version.trim();
  return version ? Number(version) : undefined;
}

export function parseDatabaseState(stdout: string): string | undefined {
  return (
    markerRows(stdout, DATABASE_STATE_MARKER, ['state'])[0]?.state.trim() ||
    undefined
  );
}
