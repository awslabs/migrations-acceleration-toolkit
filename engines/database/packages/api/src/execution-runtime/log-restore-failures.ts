/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IDatabaseLogRestores } from '../schema/log-restore.js';

const MAX_FAILED_LOG_RESTORES = 3;

interface IFailedLog {
  readonly caughtUpTo?: string;
  readonly fileName: string;
  readonly taskIds: Set<string>;
  /** As of its latest failure: when its copy reached S3, and when MAT saw it fail. */
  uploadedAt: number;
  seenAt: number;
}

/** A server's failed logs by database, across one run's rounds. */
export type FailedLogRestores = Map<string, IFailedLog>;

/** Whether MAT restores the log RDS failed again now, later, or not at all. */
type FailedLogRetry =
  | { readonly next: 'restore' }
  | { readonly next: 'wait'; readonly retryAt: number }
  | { readonly next: 'stop'; readonly reason: string };

/**
 * Restoring a log RDS failed again gets it past a passing problem. A copy
 * uploaded while the source still wrote it is replaced by the next upload,
 * so MAT waits for a new copy, or `retryAfterMs`. It stops once RDS has
 * failed the same log three times without the database moving on: retrying
 * would only fail the same way.
 */
export function failedLogRetry(
  failures: FailedLogRestores,
  { databaseName, caughtUpTo, failedRestore }: IDatabaseLogRestores,
  logs: readonly { readonly fileName: string; readonly uploadedAt: Date }[],
  retryAfterMs: number,
): FailedLogRetry {
  let failed = failures.get(databaseName);
  if (failed && failed.caughtUpTo !== caughtUpTo) {
    failures.delete(databaseName);
    failed = undefined;
  }
  if (!failedRestore) return { next: 'restore' };
  const uploadedAt =
    logs
      .find((log) => log.fileName === failedRestore.fileName)
      ?.uploadedAt.getTime() ?? 0;
  if (!failed || failed.fileName !== failedRestore.fileName) {
    failed = {
      caughtUpTo,
      fileName: failedRestore.fileName,
      taskIds: new Set(),
      uploadedAt,
      seenAt: Date.now(),
    };
    failures.set(databaseName, failed);
  }
  if (!failed.taskIds.has(failedRestore.taskId)) {
    failed.taskIds.add(failedRestore.taskId);
    failed.uploadedAt = uploadedAt;
    failed.seenAt = Date.now();
  }
  if (failed.taskIds.size >= MAX_FAILED_LOG_RESTORES) {
    return {
      next: 'stop',
      reason: failedLogRestoreMessage(failedRestore, failed.taskIds.size),
    };
  }
  const retryAt = failed.seenAt + retryAfterMs;
  return uploadedAt !== failed.uploadedAt || Date.now() >= retryAt
    ? { next: 'restore' }
    : { next: 'wait', retryAt };
}

/** RDS's reason for failing the log, and what to do about it. */
export function failedLogRestoreMessage(
  {
    fileName,
    taskId,
    lifecycle,
    taskInfo,
  }: NonNullable<IDatabaseLogRestores['failedRestore']>,
  times = 1,
): string {
  const tasks =
    times > 1 ? `${times} times in a row, most recently in task` : 'in task';
  return `RDS failed to restore ${fileName} ${tasks} ${taskId} (${lifecycle}): ${taskInfo} Fix what RDS says, then retry this step.`;
}
