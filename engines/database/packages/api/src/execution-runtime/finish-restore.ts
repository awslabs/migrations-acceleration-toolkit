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
import type { IRosterEntity } from '../schema/wave-roster.js';
import { errorMessage } from '../utils/errors.js';
import { sleep } from '../utils/sleep.js';
import { utcTime } from '../utils/time.js';
import {
  DatabaseOnlineError,
  LogsCannotBeRestoredError,
  restoreDatabaseLogs,
  type ILogRestoreRound,
} from './log-restore.js';
import {
  inLsnOrder,
  successfulRestore,
  type ILogFile,
  type ILogRestoreAttempt,
} from './log-restore-plan.js';
import {
  finalLogBackup,
  finishedOnline,
  isFinalLogOfRun,
  latestFinishTask,
  loadFinalLogsOfRun,
  type FinalLogsOfRun,
} from './restore-finished.js';
import {
  failedLogRestoreMessage,
  type FailedLogRestores,
} from './log-restore-failures.js';
import { FINAL_LOG_BACKUP_SUFFIX } from './native-backup-layout.js';
import {
  buildLogUploadCommand,
  uploadIntervalMinutes,
} from './backup-upload-commands.js';
import { withCommands } from './failure-markdown.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import {
  buildFinishRestoreSql,
  dropDatabaseCommand,
  finishedInWrongStateMessage,
  PENDING_LIFECYCLES,
  type IRestoreTask,
  START_SERVER_OVER,
  taskStatusCommand,
} from './native-restore-tsql-templates.js';
import {
  importPollAttempts,
  MIN_POLL_ATTEMPTS,
  POLL_INTERVAL_MS,
} from './poll-window.js';
import {
  type IRdsTarget,
  openRestoreServer,
  readDatabaseState,
} from './rds-target.js';
import { waitForRdsTask } from './rds-task-wait.js';
import { failedDatabase } from './server-result.js';
import { executeTSql } from './tsql-execution.js';
import {
  withServerProgress,
  type DatabaseProgress as WaveDatabaseProgress,
  type ReportDatabaseProgress,
  type ReportProgress as ReportWaveProgress,
  type IDatabaseFinishProgress,
  rdsTaskProgress,
} from './sqlserver-wave-progress.js';

const MIN_STALL_MINUTES = 30;

type DatabaseProgress = WaveDatabaseProgress<IDatabaseFinishProgress>;
type ReportProgress = ReportWaveProgress<IDatabaseFinishProgress>;

interface IServerToFinish {
  readonly target: IRdsTarget;
  readonly plan: IServerBackupPlan;
  readonly finalLogs: FinalLogsOfRun;
  readonly failedLogRestores: FailedLogRestores;
  readonly report: ReportDatabaseProgress<IDatabaseFinishProgress>;
}

interface IDatabaseProgress {
  readonly databaseName: string;
  redoStartLsn?: bigint;
  progressAt: number;
  /** How long it may go without getting further, as of its latest round. */
  waitMs: number;
}

/**
 * Restores each database's remaining logs, up to the end of its final log
 * backup, taken once its applications stopped, then brings it online.
 */
export async function runFinishRestore(
  migrationId: string,
  record: IInventoryRecord,
  { waveId, entity }: Pick<ExecutionRunContext, 'waveId' | 'entity'>,
): Promise<IServerRestoreResult> {
  return withServerProgress<IDatabaseFinishProgress, IServerRestoreResult>(
    'finish-restore',
    { migrationId, waveId, dbIdentifier: record.dbIdentifier },
    (report) => bringDatabasesOnline(migrationId, record, entity, report),
  );
}

async function bringDatabasesOnline(
  migrationId: string,
  record: IInventoryRecord,
  entity: IRosterEntity,
  report: ReportDatabaseProgress<IDatabaseFinishProgress>,
): Promise<IServerRestoreResult> {
  const { target, plan } = await openRestoreServer(migrationId, record);
  const server: IServerToFinish = {
    target,
    plan,
    finalLogs: await loadFinalLogsOfRun(migrationId, plan.projectName, entity),
    failedLogRestores: new Map(),
    report,
  };
  // Side by side, so one waiting on RDS or on its final log holds up none of the others.
  const databases = await Promise.all(
    plan.databaseNames.map((databaseName) =>
      bringDatabaseOnline(server, databaseName),
    ),
  );
  return { dbIdentifier: record.dbIdentifier, databases };
}

/** Its result once it is online, or MAT gives up on it. */
async function bringDatabaseOnline(
  server: IServerToFinish,
  databaseName: string,
): Promise<IDatabaseRestoreResult> {
  const report = server.report(databaseName);
  report({ stage: 'checking' });
  const database: IDatabaseProgress = {
    databaseName,
    progressAt: Date.now(),
    waitMs: stallMinutes(server.plan) * 60_000,
  };
  let result = await resultOrRetry(server, database, () =>
    checkBeforeFinishing(server, databaseName),
  );
  while (!result) {
    result = await resultOrRetry(server, database, () =>
      restoreLogsOrBringOnline(server, database),
    );
    if (!result) await sleep(POLL_INTERVAL_MS);
  }
  report(finishedProgress(result));
  return result;
}

function finishedProgress({
  outcome,
  message,
}: IDatabaseRestoreResult): DatabaseProgress {
  if (outcome === 'failed') return { stage: 'failed', note: message };
  return { stage: outcome === 'already-online' ? 'already-online' : 'online' };
}

/**
 * The database's result, or nothing while it is on its way. An error waiting
 * does not fix fails it at once. Another may pass, such as a dropped
 * connection, a sqlcmd timeout or S3 slowing MAT down, so it fails the
 * database only once it has gone as long without getting further as MAT
 * waits.
 */
async function resultOrRetry(
  { report }: IServerToFinish,
  { databaseName, progressAt, waitMs }: IDatabaseProgress,
  work: () => Promise<IDatabaseRestoreResult | undefined>,
): Promise<IDatabaseRestoreResult | undefined> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof LogsCannotBeRestoredError) {
      return failedDatabase(databaseName, errorMessage(error));
    }
    if (Date.now() - progressAt >= waitMs) {
      return failedDatabase(
        databaseName,
        `Got no further for ${minutesSince(progressAt)} minutes. MAT's latest attempt failed: ${errorMessage(error)}`,
      );
    }
    report(databaseName)({
      stage: 'checking',
      note: `MAT's latest attempt failed, so it tries again: ${errorMessage(error)}`,
      givesUpAt: new Date(progressAt + waitMs).toISOString(),
    });
    return undefined;
  }
}

/** Its result when it is already online; nothing when it can be finished. */
async function checkBeforeFinishing(
  server: IServerToFinish,
  databaseName: string,
): Promise<IDatabaseRestoreResult | undefined> {
  const state = await readDatabaseState(server.target.connection, databaseName);
  return state === 'ONLINE' ? checkOnline(server, databaseName) : undefined;
}

/**
 * A database already online is done when RDS brought it online after
 * restoring its final log backup, since its latest full restore. An
 * interrupted run may have left that finish still running.
 */
async function checkOnline(
  { target, finalLogs }: IServerToFinish,
  databaseName: string,
): Promise<IDatabaseRestoreResult> {
  if (
    await finishedOnline(target, databaseName, finalLogs, {
      finishTask: await endedFinishTask(target, databaseName),
    })
  ) {
    return { databaseName, outcome: 'already-online' };
  }
  return failedDatabase(
    databaseName,
    withCommands(
      `Already online on the target, but brought online before its final log backup was restored, so it may lack the last changes made on the source. Drop it, then ${START_SERVER_OVER}:`,
      [dropDatabaseCommand(databaseName)],
    ),
  );
}

/**
 * Queues the database's next logs, and brings it online once its final log
 * backup is restored. Its result once it is online or MAT gives up on it;
 * nothing while it is still on its way.
 */
async function restoreLogsOrBringOnline(
  server: IServerToFinish,
  database: IDatabaseProgress,
): Promise<IDatabaseRestoreResult | undefined> {
  const { target, plan, finalLogs, failedLogRestores, report } = server;
  const { databaseName } = database;
  const reportDatabase = report(databaseName);
  let round: ILogRestoreRound;
  try {
    round = await restoreDatabaseLogs(
      target,
      databaseName,
      plan.logBackupIntervalMinutes,
      failedLogRestores,
      { retryFailedLogAfterMs: failedLogRetryDelayMs(plan) },
    );
  } catch (error) {
    if (error instanceof DatabaseOnlineError) {
      return checkOnline(server, databaseName);
    }
    throw error;
  }
  const failure = checkFinalLogIsLast(round.logs, databaseName, finalLogs);
  if (failure) return failedDatabase(databaseName, failure);
  const finalLog = finalLogBackup(round.logs, databaseName, finalLogs);
  const pending = round.attempts.filter((attempt) =>
    PENDING_LIFECYCLES.has(attempt.lifecycle),
  );
  const queued = pending.length > 0 || round.restore.length > 0;
  if (finalLog && !queued && successfulRestore(round.attempts, finalLog)) {
    return finishRestore(target, databaseName, reportDatabase);
  }
  if (
    round.redoStartLsn !== database.redoStartLsn ||
    requeuedFailedLog(round)
  ) {
    database.redoStartLsn = round.redoStartLsn;
    database.progressAt = Date.now();
  }
  const waitMs = Math.max(
    stallMinutes(plan) * 60_000,
    queued
      ? restoreWindowMs(round, pending)
      : untilFailedLogRetryMs(round, database),
  );
  database.waitMs = waitMs;
  reportDatabase({
    stage:
      queued || round.failedLogRetryAt !== undefined
        ? 'restoring-logs'
        : 'waiting-for-final-log',
    ...logRestoreProgress(round, finalLog, pending),
    givesUpAt: new Date(database.progressAt + waitMs).toISOString(),
  });
  if (Date.now() - database.progressAt < waitMs) return undefined;
  return failedDatabase(
    databaseName,
    stalled({
      plan,
      finalLogs,
      databaseName,
      round,
      finalLog,
      pending,
      waitMs,
    }),
  );
}

/**
 * Log backups taken after this run's final log backup hold changes the
 * restore would lose by ending at it, however long MAT waits.
 */
function checkFinalLogIsLast(
  logs: ILogFile[],
  databaseName: string,
  finalLogs: FinalLogsOfRun,
): string | undefined {
  const finalLog = inLsnOrder(
    logs.filter((log) => isFinalLogOfRun(log, databaseName, finalLogs)),
  ).at(-1);
  if (!finalLog) return undefined;
  // The order keeps only the latest log at each first LSN, so one taken after
  // an empty final log takes its place.
  const after = inLsnOrder(logs).filter(
    (log) =>
      log.firstLsn >= finalLog.firstLsn && log.fileName !== finalLog.fileName,
  );
  if (after.length === 0) return undefined;
  return `${after.map((log) => log.fileName).join(', ')} ${after.length === 1 ? 'was' : 'were'} taken after the final log backup ${finalLog.fileName}, so the restore cannot end at it. Remove the log backup job from the source if it is still there, take the final log backup again, then retry this step.`;
}

function logRestoreProgress(
  { result, restore, failedLogRetryAt }: ILogRestoreRound,
  finalLog: ILogFile | undefined,
  pending: ILogRestoreAttempt[],
): Omit<DatabaseProgress, 'stage'> {
  const oldest = pending.at(-1);
  const failure = result.failedRestore;
  return {
    ...(failure && failedLogRetryAt !== undefined
      ? {
          note: `RDS failed to restore ${failure.fileName} in task ${failure.taskId}: ${failure.taskInfo} MAT restores it again once a new copy reaches S3, or at ${utcTime(failedLogRetryAt)}.`,
        }
      : {}),
    queued: pending.length + restore.length,
    ...(result.caughtUpTo ? { caughtUpTo: result.caughtUpTo } : {}),
    ...(oldest
      ? {
          waitingOn: {
            taskId: oldest.taskId,
            lifecycle: oldest.lifecycle,
            fileName: oldest.fileName,
          },
        }
      : {}),
    ...(finalLog ? { finalLog: finalLog.fileName } : {}),
  };
}

/**
 * How long a database may go without getting further before MAT gives up on
 * it. The final log backup from the source's disk reaches S3 with a scheduled
 * upload.
 */
export function stallMinutes(plan: IServerBackupPlan): number {
  return plan.backupTo === 's3'
    ? MIN_STALL_MINUTES
    : Math.max(MIN_STALL_MINUTES, 2 * uploadIntervalMinutes(plan));
}

/**
 * The upload replaces a copy it took while the source still wrote the log;
 * SQL Server writes one to S3 whole, so no other copy comes.
 */
function failedLogRetryDelayMs(plan: IServerBackupPlan): number {
  return plan.backupTo === 's3' ? 0 : uploadIntervalMinutes(plan) * 60_000;
}

function requeuedFailedLog({ result, restore }: ILogRestoreRound): boolean {
  return result.failedRestore !== undefined && restore.length > 0;
}

/** No sooner than the round that restores the failed log again. */
function untilFailedLogRetryMs(
  { failedLogRetryAt }: ILogRestoreRound,
  { progressAt }: IDatabaseProgress,
): number {
  return failedLogRetryAt === undefined
    ? 0
    : failedLogRetryAt + POLL_INTERVAL_MS - progressAt;
}

/** As long as RDS may take over the logs it has queued. */
function restoreWindowMs(
  { logs, restore }: ILogRestoreRound,
  pending: ILogRestoreAttempt[],
): number {
  const fileNames = new Set([
    ...pending.map((attempt) => attempt.fileName),
    ...restore.map((log) => log.fileName),
  ]);
  const bytes = logs
    .filter((log) => fileNames.has(log.fileName))
    .reduce((total, log) => total + log.sizeBytes, 0);
  return importPollAttempts(bytes) * POLL_INTERVAL_MS;
}

interface IStall {
  readonly plan: IServerBackupPlan;
  readonly finalLogs: FinalLogsOfRun;
  readonly databaseName: string;
  readonly round: ILogRestoreRound;
  readonly finalLog: ILogFile | undefined;
  readonly pending: ILogRestoreAttempt[];
  readonly waitMs: number;
}

function stalled(stall: IStall): string {
  const { round, finalLog, pending, waitMs } = stall;
  const stuckAt = `Stuck at LSN ${round.redoStartLsn} for ${Math.round(waitMs / 60_000)} minutes`;
  // RDS works through its tasks in order, so the oldest holds up the rest.
  const oldest = pending.at(-1);
  if (oldest) {
    return withCommands(
      `${stuckAt} while RDS task ${oldest.taskId}, restoring ${oldest.fileName}, is still ${oldest.lifecycle}. Check the task, then retry this step once it has ended:`,
      [taskStatusCommand({ taskId: oldest.taskId })],
    );
  }
  if (round.result.failedRestore) {
    return `${stuckAt}. ${failedLogRestoreMessage(round.result.failedRestore)}`;
  }
  if (finalLog) {
    return `${stuckAt}, short of its final log backup ${finalLog.fileName}. ${round.result.message ?? "RDS's restore tasks for it say why."}`;
  }
  return noFinalLog(stall);
}

function noFinalLog(stall: IStall): string {
  const { plan, finalLogs, databaseName, round } = stall;
  const earlier = round.logs
    .filter(
      (log) => log.final && !isFinalLogOfRun(log, databaseName, finalLogs),
    )
    .map((log) => log.fileName);
  const text = [
    missingFinalLog(stall),
    ...(earlier.length > 0
      ? [
          `${earlier.join(', ')} ${earlier.length === 1 ? 'is' : 'are'} from an earlier attempt, so ${earlier.length === 1 ? 'it does' : 'they do'} not end the restore.`,
        ]
      : []),
  ].join(' ');
  if (plan.backupTo === 's3') {
    return `${text} SQL Server writes it to S3 itself, so check that it was taken.`;
  }
  return withCommands(
    `${text} ${finalLogs.takenBy === 'you' ? "Take it if you haven't, then upload it:" : 'Upload it:'}`,
    [buildLogUploadCommand(plan, databaseName)],
  );
}

function missingFinalLog({ finalLogs, databaseName, waitMs }: IStall): string {
  const waited = `after ${Math.round(waitMs / 60_000)} minutes`;
  const record =
    finalLogs.takenBy === 'mat' ? finalLogs.records[databaseName] : undefined;
  if (record) {
    return `MAT's final log backup ${record.fileName} is not in S3 ${waited}.`;
  }
  const since =
    finalLogs.takenBy === 'you' && finalLogs.requestedAt
      ? ` taken after ${utcTime(finalLogs.requestedAt)}`
      : '';
  return `No final log backup (…${FINAL_LOG_BACKUP_SUFFIX}.trn)${since} is in S3 ${waited}.`;
}

async function finishRestore(
  target: IRdsTarget,
  databaseName: string,
  report: ReportProgress,
): Promise<IDatabaseRestoreResult> {
  const running = await endedFinishTask(target, databaseName, report);
  if (running) return resultOfFinishTask(target, databaseName, running);
  const latest = await latestFinishTask(target, databaseName);
  await executeTSql(target.connection, buildFinishRestoreSql(databaseName));
  return resultOfFinishTask(
    target,
    databaseName,
    await waitForFinishTask(
      target,
      databaseName,
      Number(latest?.taskId ?? 0),
      report,
    ),
  );
}

/** The finish task an interrupted run left running, once it has ended. */
async function endedFinishTask(
  target: IRdsTarget,
  databaseName: string,
  report?: ReportProgress,
): Promise<IRestoreTask | undefined> {
  const latest = await latestFinishTask(target, databaseName);
  return latest && PENDING_LIFECYCLES.has(latest.lifecycle)
    ? waitForFinishTask(target, databaseName, Number(latest.taskId) - 1, report)
    : undefined;
}

function waitForFinishTask(
  target: IRdsTarget,
  databaseName: string,
  earlierTaskId: number,
  report?: ReportProgress,
): Promise<IRestoreTask> {
  return waitForRdsTask({
    kind: 'finish restore',
    find: async () => {
      const latest = await latestFinishTask(target, databaseName);
      return latest && Number(latest.taskId) > earlierTaskId
        ? latest
        : undefined;
    },
    report: (task) =>
      report?.({
        stage: 'bringing-online',
        ...(task ? { task: rdsTaskProgress(task) } : {}),
      }),
    givesUp: (attempt) => attempt >= MIN_POLL_ATTEMPTS,
    notStarted: 'RDS had not started finishing the restore',
  });
}

async function resultOfFinishTask(
  target: IRdsTarget,
  databaseName: string,
  task: IRestoreTask,
): Promise<IDatabaseRestoreResult> {
  if (task.lifecycle !== 'SUCCESS') {
    return failedDatabase(
      databaseName,
      `RDS finish restore task ${task.taskId} ended ${task.lifecycle}: ${task.taskInfo}`,
    );
  }
  const state = await readDatabaseState(target.connection, databaseName);
  return state === 'ONLINE'
    ? { databaseName, outcome: 'restored' }
    : failedDatabase(
        databaseName,
        finishedInWrongStateMessage(state, 'ONLINE'),
      );
}

function minutesSince(time: number): number {
  return Math.round((Date.now() - time) / 60_000);
}
