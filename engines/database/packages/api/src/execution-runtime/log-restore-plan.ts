/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IDatabaseLogRestores } from '../schema/log-restore.js';
import { utcTime } from '../utils/time.js';
import {
  dropRestoringDatabase,
  FAILED_LIFECYCLES,
  PENDING_LIFECYCLES,
  type RestoreLifecycle,
} from './native-restore-tsql-templates.js';

const MAX_QUEUED_LOGS = 10;
const LOG_BACKUP_CHECKS =
  "Check that SQL Server Agent, MAT's log backup job and the upload are running on the source";

export interface ILogFile {
  readonly fileName: string;
  readonly takenAt: string;
  readonly firstLsn: bigint;
  readonly final: boolean;
  readonly sizeBytes: number;
  readonly uploadedAt: Date;
}

/** One of MAT's log restore tasks on the target; newest first in a list. */
export interface ILogRestoreAttempt {
  readonly fileName: string;
  readonly taskId: string;
  readonly lifecycle: RestoreLifecycle;
  readonly taskInfo: string;
}

export interface ILogRestoreState {
  readonly databaseName: string;
  readonly redoStartLsn: bigint;
  readonly logs: ILogFile[];
  readonly attempts: ILogRestoreAttempt[];
  readonly now: Date;
  readonly logBackupIntervalMinutes: number;
}

export interface ILogRestorePlan {
  readonly result: IDatabaseLogRestores;
  readonly restore: ILogFile[];
  readonly warnings: string[];
}

export function successfulRestore(
  attempts: ILogRestoreAttempt[],
  log: ILogFile,
): ILogRestoreAttempt | undefined {
  return attempts.find(
    (attempt) =>
      attempt.fileName === log.fileName && attempt.lifecycle === 'SUCCESS',
  );
}

// SQL Server's Msg 4326, for a log that ends before the LSN the database needs.
const TOO_EARLY_RE = /too early to apply/i;

/**
 * Each log backup starts where the one before it ended, so the next one to
 * restore is the latest that starts at or before the LSN the database needs.
 * It may already be restored, when nothing newer has been uploaded since.
 */
export function planLogRestores(state: ILogRestoreState): ILogRestorePlan {
  const { databaseName, redoStartLsn, attempts } = state;
  const logs = inLsnOrder(state.logs);
  const latestAttempt = (log: ILogFile) =>
    attempts.find((attempt) => attempt.fileName === log.fileName);
  const restored = (log: ILogFile) =>
    successfulRestore(attempts, log) !== undefined;

  const atOrBefore = logs.filter((log) => log.firstLsn <= redoStartLsn).length;
  const latest = logs[atOrBefore - 1];
  const next =
    latest && restored(latest) ? atOrBefore : Math.max(atOrBefore - 1, 0);
  const lastRestored =
    next > 0 && restored(logs[next - 1]) ? logs[next - 1] : undefined;
  const report = (
    outcome: IDatabaseLogRestores['outcome'],
    details: Partial<IDatabaseLogRestores> = {},
  ): IDatabaseLogRestores => ({
    databaseName,
    outcome,
    ...(lastRestored ? { caughtUpTo: lastRestored.takenAt } : {}),
    ...details,
  });
  const warnings = staleLogWarnings(state);

  const nextLog = logs.at(next);
  if (!nextLog) {
    if (lastRestored) {
      return { result: report('caught-up'), restore: [], warnings };
    }
    return {
      result: report('waiting', {
        message: `No log backup is in S3 yet. ${LOG_BACKUP_CHECKS}.`,
      }),
      restore: [],
      warnings,
    };
  }
  if (nextLog.firstLsn > redoStartLsn) {
    return {
      result: report('waiting', { message: missingLog(state, nextLog) }),
      restore: [],
      warnings,
    };
  }

  const failure = failedSinceLastRestore(attempts, latestAttempt(nextLog));
  // The latest log at or before the LSN the database needs ends before it,
  // so the log backup after it is not in S3 yet: restoring it again would
  // fail again.
  if (failure && TOO_EARLY_RE.test(failure.taskInfo)) {
    const after = logs.at(next + 1);
    return {
      result: report('waiting', {
        message: after
          ? missingLog(state, after)
          : `Waiting for the log backup that holds LSN ${redoStartLsn}: ${nextLog.fileName}, the latest in S3, ends before it.`,
      }),
      restore: [],
      warnings,
    };
  }

  const queue = logs.slice(next);
  const pending = queue.filter((log) => {
    const lifecycle = latestAttempt(log)?.lifecycle;
    return lifecycle !== undefined && PENDING_LIFECYCLES.has(lifecycle);
  });
  // The logs after a failed one fail too, so only it is tried again.
  const restore = failure
    ? pending.length === 0
      ? [nextLog]
      : []
    : queue
        .filter((log) => !pending.includes(log))
        .slice(0, Math.max(MAX_QUEUED_LOGS - pending.length, 0));
  return {
    result: report('restoring', {
      queued: queue
        .filter((log) => pending.includes(log) || restore.includes(log))
        .map((log) => log.fileName),
      ...(failure
        ? {
            failedRestore: {
              fileName: nextLog.fileName,
              taskId: failure.taskId,
              lifecycle: failure.lifecycle,
              taskInfo: failure.taskInfo,
            },
          }
        : {}),
    }),
    restore,
    warnings,
  };
}

/**
 * The attempt, if RDS failed it after the last log it restored. One RDS tried
 * before the log ahead of it was restored failed for that reason alone, and
 * is queued as usual.
 */
function failedSinceLastRestore(
  attempts: ILogRestoreAttempt[],
  attempt: ILogRestoreAttempt | undefined,
): ILogRestoreAttempt | undefined {
  if (!attempt || !FAILED_LIFECYCLES.has(attempt.lifecycle)) return undefined;
  const lastRestore = Math.max(
    0,
    ...attempts
      .filter((candidate) => candidate.lifecycle === 'SUCCESS')
      .map((candidate) => Number(candidate.taskId)),
  );
  return Number(attempt.taskId) > lastRestore ? attempt : undefined;
}

/**
 * Logs can reach S3 out of order, and a large one takes a while to upload, so
 * from S3 alone a log still on its way looks the same as one that never comes.
 */
function missingLog(
  {
    databaseName,
    redoStartLsn,
    now,
    logBackupIntervalMinutes,
  }: ILogRestoreState,
  nextLog: ILogFile,
): string {
  const waiting = `Waiting for the log backup that holds LSN ${redoStartLsn}.`;
  const waitedMinutes = Math.floor(
    (now.getTime() - nextLog.uploadedAt.getTime()) / 60_000,
  );
  if (waitedMinutes < 2 * logBackupIntervalMinutes) return waiting;
  return `${waiting} ${nextLog.fileName}, which comes after it, reached S3 ${waitedMinutes} minutes ago. If a large log is still uploading, wait. If another tool took a log backup in between, upload it next to the others, named …_<backup_finish_date in UTC, as yyyyMMddHHmmssfff>_<first_lsn>.trn from msdb.dbo.backupset on the source. If that backup is gone, no more logs can be restored on top of the database. ${dropRestoringDatabase(databaseName, 'back it up and restore it again')}`;
}

function staleLogWarnings({
  databaseName,
  logs,
  now,
  logBackupIntervalMinutes,
}: ILogRestoreState): string[] {
  if (logs.length === 0) return [];
  const lastUploadMs = Math.max(...logs.map((log) => log.uploadedAt.getTime()));
  if (now.getTime() - lastUploadMs < 2 * logBackupIntervalMinutes * 60_000) {
    return [];
  }
  return [
    `No new log backup of ${databaseName} has reached S3 since ${utcTime(lastUploadMs)}. ${LOG_BACKUP_CHECKS}, and that ${databaseName} still uses the FULL recovery model.`,
  ];
}

/** A log backup that failed part way leaves a file starting where the retry does. */
export function inLsnOrder(logs: ILogFile[]): ILogFile[] {
  const sorted = [...logs].sort((a, b) =>
    a.firstLsn === b.firstLsn
      ? a.takenAt.localeCompare(b.takenAt)
      : a.firstLsn < b.firstLsn
        ? -1
        : 1,
  );
  return sorted.filter(
    (log, index) => sorted[index + 1]?.firstLsn !== log.firstLsn,
  );
}
