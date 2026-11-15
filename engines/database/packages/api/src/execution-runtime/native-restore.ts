/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { ExecutionRunContext } from '../procedures/execution-async-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type {
  IDatabaseRestoreResult,
  IServerRestoreResult,
} from '../schema/native-restore.js';
import type { ISqlCmdConnection } from '../sql-server-collector/sqlcmd-executor.js';
import { mapWithConcurrency } from '../utils/concurrency.js';
import { loadBackupRequest } from './backup-request-store.js';
import { withCommands } from './failure-markdown.js';
import {
  waitForUpload,
  type IServerOfUploads,
} from './full-backup-upload-wait.js';
import {
  loadFullBackupRecords,
  recordedBytes,
  recordOf,
} from './full-backup-store.js';
import {
  fullBackupArn,
  fullBackupUri,
  isFullBackupArn,
  listFullBackups,
  type IFullBackup,
} from './native-backup-layout.js';
import {
  buildLatestRestoreTaskSql,
  buildStartRestoreSql,
  dropDatabaseCommand,
  dropRestoringDatabase,
  FAILED_LIFECYCLES,
  FINISHED_LIFECYCLES,
  finishedInWrongStateMessage,
  type IRestoreTask,
  onlineBeforeLogsMessage,
} from './native-restore-tsql-templates.js';
import { RESTORABLE_DATABASE_NAME_RULE } from './tsql-literals.js';
import { importPollAttempts, MAX_POLL_ATTEMPTS_CAP } from './poll-window.js';
import {
  latestRdsTask,
  openRestoreServer,
  readDatabaseState,
} from './rds-target.js';
import {
  loadFinishedCheck,
  matBacksUp,
  type FinishedOnlineCheck,
} from './restore-finished.js';
import { waitForRdsTask } from './rds-task-wait.js';
import { failedDatabase } from './server-result.js';
import { executeTSql } from './tsql-execution.js';
import {
  rdsTaskProgress,
  withServerProgress,
  type DatabaseProgress as WaveDatabaseProgress,
  type IDatabaseRestoreProgress,
  type ReportDatabaseProgress,
  type ReportProgress as ReportWaveProgress,
} from './sqlserver-wave-progress.js';
import { errorMessage } from '../utils/errors.js';

// Each database in flight polls S3 or RDS every few seconds, and RDS restores
// only two at a time.
const DATABASE_CONCURRENCY = 10;

interface IServerToRestore extends IServerOfUploads {
  readonly finishedOnline: FinishedOnlineCheck;
  readonly report: ReportDatabaseProgress<IDatabaseRestoreProgress>;
}

type DatabaseProgress = WaveDatabaseProgress<IDatabaseRestoreProgress>;
type ReportProgress = ReportWaveProgress<IDatabaseRestoreProgress>;

/**
 * Leaves each database restoring, so the log backups taken since can be
 * restored on top of it.
 */
export async function runFullRestore(
  migrationId: string,
  record: IInventoryRecord,
  { waveId, entity }: Pick<ExecutionRunContext, 'waveId' | 'entity'>,
): Promise<IServerRestoreResult> {
  return withServerProgress<IDatabaseRestoreProgress, IServerRestoreResult>(
    'full-restore',
    { migrationId, waveId, dbIdentifier: record.dbIdentifier },
    async (report) => {
      const { target, plan } = await openRestoreServer(migrationId, record);
      return restoreServer({
        target,
        plan,
        // A backup SQL Server writes to S3 itself is complete once every
        // stripe is there; one taken to the source disk may still be uploading.
        // MAT's records outlast runs and waves, so they are of the backups in
        // S3 only for a server MAT backs up on this wave.
        matBackups:
          matBacksUp(entity) && plan.backupTo !== 's3'
            ? await loadFullBackupRecords(migrationId, plan.projectName)
            : {},
        backupsRequestedAt: await loadBackupRequest(
          migrationId,
          plan.projectName,
          'full-backups',
        ),
        finishedOnline: await loadFinishedCheck(
          migrationId,
          plan.projectName,
          entity,
        ),
        report,
      });
    },
  );
}

async function restoreServer(
  server: IServerToRestore,
): Promise<IServerRestoreResult> {
  const { record, s3, bucketName } = server.target;
  const { databaseNames, manualDatabaseNames } = server.plan;
  const backups = await listFullBackups(s3, bucketName);
  const backupsByName = new Map(
    backups.map((backup) => [backup.databaseName, backup]),
  );
  // Side by side, so each waits for its upload while the others restore.
  const databases = await mapWithConcurrency(
    databaseNames,
    DATABASE_CONCURRENCY,
    (databaseName) =>
      restoreDatabase(
        server,
        backupsByName.get(databaseName) ??
          backupMatTook(server, databaseName) ?? { databaseName, sizeBytes: 0 },
      ),
  );
  const warnings = [
    ...manualMigrationWarnings(manualDatabaseNames),
    ...unlistedBackupWarnings(
      [...databaseNames, ...manualDatabaseNames],
      backups,
    ),
  ];
  return {
    dbIdentifier: record.dbIdentifier,
    databases,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

async function restoreDatabase(
  server: IServerToRestore,
  backup: IFullBackup,
): Promise<IDatabaseRestoreResult> {
  const report = server.report(backup.databaseName);
  report({ stage: 'checking' });
  const result = await attemptRestore(server, backup, report);
  report(finishedProgress(result));
  return result;
}

function finishedProgress({
  outcome,
  message,
}: IDatabaseRestoreResult): DatabaseProgress {
  if (outcome === 'failed') return { stage: 'failed', note: message };
  return {
    stage: outcome === 'already-restoring' ? 'already-restoring' : 'restored',
  };
}

async function attemptRestore(
  server: IServerToRestore,
  backup: IFullBackup,
  report: ReportProgress,
): Promise<IDatabaseRestoreResult> {
  const { connection, bucketName } = server.target;
  const { databaseName } = backup;
  try {
    let { sizeBytes } = backup;
    const initialState = await readDatabaseState(connection, databaseName);
    if (initialState === undefined) {
      if (!(await isRestoreUnderway(server, databaseName))) {
        sizeBytes = await waitForUpload(server, databaseName, report);
        await startRestore(connection, bucketName, databaseName);
      }
    } else {
      const previousTask = await latestRestoreTask(connection, databaseName);
      if (
        !previousTask ||
        !isFullBackupArn(previousTask.s3ObjectArn, bucketName, databaseName)
      ) {
        return failedDatabase(
          databaseName,
          notRestoredByMat(bucketName, databaseName),
        );
      }
      if (FAILED_LIFECYCLES.has(previousTask.lifecycle)) {
        return failedDatabase(
          databaseName,
          leftBehindByFailedRestore(databaseName, previousTask),
        );
      }
      if (initialState === 'ONLINE') {
        if (await server.finishedOnline(server.target, databaseName)) {
          return { databaseName, outcome: 'already-online' };
        }
        return failedDatabase(
          databaseName,
          onlineBeforeLogsMessage(
            databaseName,
            'retry this step to restore it again',
          ),
        );
      }
      if (
        initialState === 'RESTORING' &&
        previousTask.lifecycle === 'SUCCESS'
      ) {
        return { databaseName, outcome: 'already-restoring' };
      }
    }
    const task = await waitForRestore(
      connection,
      databaseName,
      importPollAttempts(sizeBytes),
      report,
    );
    if (task.lifecycle !== 'SUCCESS') {
      return failedDatabase(
        databaseName,
        `RDS restore task ${task.taskId} ended ${task.lifecycle}: ${task.taskInfo} Fix what RDS says, then retry this step.`,
      );
    }
    const finalState = await readDatabaseState(connection, databaseName);
    if (finalState !== 'RESTORING') {
      return failedDatabase(
        databaseName,
        finishedInWrongStateMessage(finalState, 'RESTORING'),
      );
    }
    return { databaseName, outcome: 'restored' };
  } catch (error) {
    return failedDatabase(databaseName, errorMessage(error));
  }
}

/**
 * RDS creates the database a while after accepting the restore, so a retry
 * soon after an interrupted run finds no database but MAT's task still
 * running.
 */
async function isRestoreUnderway(
  { target }: IServerToRestore,
  databaseName: string,
): Promise<boolean> {
  const task = await latestRestoreTask(target.connection, databaseName);
  return (
    task !== undefined &&
    !FINISHED_LIFECYCLES.has(task.lifecycle) &&
    isFullBackupArn(task.s3ObjectArn, target.bucketName, databaseName)
  );
}

async function startRestore(
  connection: ISqlCmdConnection,
  bucketName: string,
  databaseName: string,
): Promise<void> {
  await executeTSql(
    connection,
    buildStartRestoreSql({
      databaseName,
      backupArn: fullBackupArn(bucketName, databaseName),
    }),
  );
}

/** A restore RDS has queued behind others has not started using its window. */
function waitForRestore(
  connection: ISqlCmdConnection,
  databaseName: string,
  maxAttempts: number,
  report: ReportProgress,
): Promise<IRestoreTask> {
  let running = 0;
  return waitForRdsTask({
    kind: 'restore',
    find: () => latestRestoreTask(connection, databaseName),
    report: (task) => {
      if (task && task.lifecycle !== 'CREATED') running++;
      report({
        stage: 'restoring',
        ...(task ? { task: rdsTaskProgress(task) } : {}),
      });
    },
    givesUp: (attempt) =>
      running >= maxAttempts || attempt >= MAX_POLL_ATTEMPTS_CAP,
    notStarted: 'RDS had not started restoring it',
  });
}

function latestRestoreTask(
  connection: ISqlCmdConnection,
  databaseName: string,
): Promise<IRestoreTask | undefined> {
  return latestRdsTask(connection, buildLatestRestoreTaskSql(databaseName));
}

function notRestoredByMat(bucketName: string, databaseName: string): string {
  return withCommands(
    `Already exists on the target, but MAT did not restore it from ${fullBackupUri(bucketName, databaseName)}. Remove it from this server's migration databases, or drop it if it isn't needed:`,
    [dropDatabaseCommand(databaseName)],
  );
}

function leftBehindByFailedRestore(
  databaseName: string,
  task: IRestoreTask,
): string {
  return `Left on the target by an earlier failed restore (RDS task ${task.taskId}: ${task.taskInfo}). ${dropRestoringDatabase(databaseName, 'retry this step')}`;
}

function backupMatTook(
  server: IServerToRestore,
  databaseName: string,
): IFullBackup | undefined {
  const matBackup = recordOf(server.matBackups, databaseName);
  return matBackup
    ? { databaseName, sizeBytes: recordedBytes(matBackup) }
    : undefined;
}

function manualMigrationWarnings(manual: string[]): string[] {
  if (manual.length === 0) return [];
  return [
    `MAT cannot restore ${manual.join(', ')}: ${RESTORABLE_DATABASE_NAME_RULE} Migrate them manually.`,
  ];
}

function unlistedBackupWarnings(
  databaseNames: string[],
  backups: IFullBackup[],
): string[] {
  const unlisted = backups
    .map((backup) => backup.databaseName)
    .filter((databaseName) => !databaseNames.includes(databaseName));
  if (unlisted.length === 0) return [];
  return [
    `Backups for ${unlisted.join(', ')} are in the bucket but not in this server's migration databases, so they were not restored.`,
  ];
}
