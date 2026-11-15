/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IRosterEntity } from '../schema/wave-roster.js';
import { loadBackupRequest } from './backup-request-store.js';
import {
  loadFinalLogRecords,
  type IFinalLogRecord,
} from './final-log-store.js';
import { readLogRestoreHistory } from './log-restore-history.js';
import {
  inLsnOrder,
  successfulRestore,
  type ILogFile,
} from './log-restore-plan.js';
import { CLOCK_SKEW_MS } from './native-backup-layout.js';
import {
  buildLatestFinishRestoreTaskSql,
  type IRestoreTask,
} from './native-restore-tsql-templates.js';
import { latestRdsTask, type IRdsTarget } from './rds-target.js';
import type { SqlServerPath } from './sqlserver-execution-route.js';
import { SQLSERVER_STEPS } from './sqlserver-steps.js';

/** Finish the restore succeeded for this server on this wave, which a continued run keeps. */
export function restoreFinished(entity: IRosterEntity): boolean {
  return entity.steps[SQLSERVER_STEPS.finishRestore]?.status === 'succeeded';
}

/** MAT takes the server's backups on this wave, through its login to the source. */
export function matBacksUp(entity: IRosterEntity): boolean {
  return entity.path === ('mat-backs-up' satisfies SqlServerPath);
}

/**
 * How to tell a server's final log backups of this run from those an earlier
 * attempt or run left in S3: by the file MAT took of each database, or, for a
 * server you back up, by being taken after this run asked you for them.
 */
export type FinalLogsOfRun =
  | {
      readonly takenBy: 'mat';
      readonly records: Readonly<Record<string, IFinalLogRecord>>;
    }
  | { readonly takenBy: 'you'; readonly requestedAt: Date | undefined };

export async function loadFinalLogsOfRun(
  migrationId: string,
  projectName: string,
  entity: IRosterEntity,
): Promise<FinalLogsOfRun> {
  if (matBacksUp(entity)) {
    return {
      takenBy: 'mat',
      records: await loadFinalLogRecords(migrationId, projectName),
    };
  }
  return {
    takenBy: 'you',
    requestedAt: await loadBackupRequest(
      migrationId,
      projectName,
      'final-log-backups',
    ),
  };
}

/** Whether a database online on the target is so because MAT finished its restore. */
export type FinishedOnlineCheck = (
  target: IRdsTarget,
  databaseName: string,
) => Promise<boolean>;

/**
 * Only a server continued on a run again, whose restore MAT finished, has
 * databases a step run again leaves online.
 */
export async function loadFinishedCheck(
  migrationId: string,
  projectName: string,
  entity: IRosterEntity,
): Promise<FinishedOnlineCheck> {
  if (!restoreFinished(entity)) return async () => false;
  const finalLogs = await loadFinalLogsOfRun(migrationId, projectName, entity);
  return (target, databaseName) =>
    finishedOnline(target, databaseName, finalLogs);
}

export function latestFinishTask(
  { connection }: IRdsTarget,
  databaseName: string,
): Promise<IRestoreTask | undefined> {
  return latestRdsTask(
    connection,
    buildLatestFinishRestoreTaskSql(databaseName),
  );
}

/**
 * RDS brought the database online after restoring its final log backup of
 * this run, since its latest full restore: its restore is finished, so a step
 * run again leaves it as it is. `finishTask` is the finish task to judge, when
 * the caller has waited for one.
 */
export async function finishedOnline(
  target: IRdsTarget,
  databaseName: string,
  finalLogs: FinalLogsOfRun,
  { finishTask }: { readonly finishTask?: IRestoreTask } = {},
): Promise<boolean> {
  const task = finishTask ?? (await latestFinishTask(target, databaseName));
  const { logs, attempts } = await readLogRestoreHistory(target, databaseName);
  const finalLog = finalLogBackup(logs, databaseName, finalLogs);
  const finalLogRestore = finalLog && successfulRestore(attempts, finalLog);
  return (
    task?.lifecycle === 'SUCCESS' &&
    finalLogRestore !== undefined &&
    Number(task.taskId) > Number(finalLogRestore.taskId)
  );
}

/**
 * The log backup a database's restore ends at: the last in the order they are
 * restored, when it is this run's final log backup.
 */
export function finalLogBackup(
  logs: ILogFile[],
  databaseName: string,
  finalLogs: FinalLogsOfRun,
): ILogFile | undefined {
  const last = inLsnOrder(logs).at(-1);
  return last && isFinalLogOfRun(last, databaseName, finalLogs)
    ? last
    : undefined;
}

/**
 * This run's final log backup of the database. One an earlier attempt or run
 * left in S3 is restored like any other log, on the way to it.
 */
export function isFinalLogOfRun(
  log: ILogFile,
  databaseName: string,
  finalLogs: FinalLogsOfRun,
): boolean {
  if (!log.final) return false;
  if (finalLogs.takenBy === 'mat') {
    return log.fileName === finalLogs.records[databaseName]?.fileName;
  }
  // The name has the source's clock in it, and the request MAT's.
  return (
    finalLogs.requestedAt !== undefined &&
    Date.parse(log.takenAt) >= finalLogs.requestedAt.getTime() - CLOCK_SKEW_MS
  );
}
