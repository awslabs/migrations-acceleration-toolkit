/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import type {
  IDatabaseLogRestores,
  IServerLogRestores,
} from '../schema/log-restore.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import { errorMessage } from '../utils/errors.js';
import { withCommands } from './failure-markdown.js';
import {
  failedLogRetry,
  type FailedLogRestores,
} from './log-restore-failures.js';
import {
  readLogRestoreHistory,
  type ILogRestoreHistory,
} from './log-restore-history.js';
import {
  planLogRestores,
  type ILogFile,
  type ILogRestorePlan,
} from './log-restore-plan.js';
import { logBackupArn, logBackupUri } from './native-backup-layout.js';
import {
  buildRestoreLogSql,
  buildRestorePositionSql,
  type IRestorePosition,
  onlineBeforeLogsMessage,
  parseRestorePosition,
  START_SERVER_OVER,
  taskStatusCommand,
} from './native-restore-tsql-templates.js';
import { openRestoreServer, type IRdsTarget } from './rds-target.js';
import { loadFinishedCheck } from './restore-finished.js';
import { failedDatabase } from './server-result.js';
import { executeTSql } from './tsql-execution.js';
import { oneLine } from '../utils/markdown.js';

/** A database's restore position and history, and what was queued on top of it. */
export interface ILogRestoreRound extends ILogRestorePlan, ILogRestoreHistory {
  readonly redoStartLsn: bigint;
  /** When MAT restores the log RDS failed again, unless a new copy reaches S3 sooner. */
  readonly failedLogRetryAt?: number;
}

/** Waiting does not change it: the database is not restoring on the target, or RDS keeps failing the same log. */
export class LogsCannotBeRestoredError extends Error {}

/** No more logs can be restored on top of a database that is online. */
export class DatabaseOnlineError extends LogsCannotBeRestoredError {}

/**
 * Restores every log backup of the server uploaded since the last pass onto
 * its databases left restoring, and reports how far each one has got.
 */
export async function restoreServerLogs(
  migrationId: string,
  record: IInventoryRecord,
  entity: IRosterEntity,
  failedLogs: FailedLogRestores,
): Promise<IServerLogRestores> {
  const { target, plan } = await openRestoreServer(migrationId, record);
  const finishedOnline = await loadFinishedCheck(
    migrationId,
    plan.projectName,
    entity,
  );
  const databases: IDatabaseLogRestores[] = [];
  const warnings: string[] = [];
  for (const databaseName of plan.databaseNames) {
    try {
      const restored = await restoreDatabaseLogs(
        target,
        databaseName,
        plan.logBackupIntervalMinutes,
        failedLogs,
      );
      databases.push(restored.result);
      warnings.push(...restored.warnings);
    } catch (error) {
      databases.push(
        await databaseLogRestoreFailure(error, databaseName, () =>
          finishedOnline(target, databaseName),
        ),
      );
    }
  }
  return {
    dbIdentifier: record.dbIdentifier,
    logBackupIntervalMinutes: plan.logBackupIntervalMinutes,
    databases,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Online after its final log backup, a database's restore is finished. MAT
 * checks that again on its next pass when the check itself fails.
 */
async function databaseLogRestoreFailure(
  error: unknown,
  databaseName: string,
  restoreFinished: () => Promise<boolean>,
): Promise<IDatabaseLogRestores> {
  if (error instanceof DatabaseOnlineError) {
    try {
      if (await restoreFinished()) {
        return {
          databaseName,
          outcome: 'caught-up',
          message:
            'Online on the target after its final log backup: its restore is finished.',
        };
      }
    } catch (checkError) {
      return failedDatabase(
        databaseName,
        `${errorMessage(error)} MAT could not check whether its restore had finished: ${errorMessage(checkError)}`,
      );
    }
  }
  return {
    ...failedDatabase(databaseName, errorMessage(error)),
    ...(error instanceof LogsCannotBeRestoredError
      ? { cannotContinue: true as const }
      : {}),
  };
}

/**
 * Queues the database's next logs. A log RDS failed is queued again at once,
 * or after `retryFailedLogAfterMs` unless a new copy reaches S3 sooner, and
 * MAT gives up on it before queuing it again once RDS has failed it three
 * times.
 */
export async function restoreDatabaseLogs(
  target: IRdsTarget,
  databaseName: string,
  logBackupIntervalMinutes: number,
  failedLogs: FailedLogRestores,
  {
    retryFailedLogAfterMs = 0,
  }: { readonly retryFailedLogAfterMs?: number } = {},
): Promise<ILogRestoreRound> {
  const { connection, bucketName } = target;
  const history = await readLogRestoreHistory(target, databaseName);
  // Read after the tasks, so every restore they list as done shows in it.
  const redoStartLsn = restorePosition(
    databaseName,
    parseRestorePosition(
      await executeTSql(connection, buildRestorePositionSql(databaseName)),
    ),
  );
  const plan = planLogRestores({
    databaseName,
    redoStartLsn,
    logs: history.logs,
    attempts: history.attempts,
    now: new Date(),
    logBackupIntervalMinutes,
  });
  const retry = failedLogRetry(
    failedLogs,
    plan.result,
    history.logs,
    retryFailedLogAfterMs,
  );
  if (retry.next === 'stop') throw new LogsCannotBeRestoredError(retry.reason);
  const restore = retry.next === 'wait' ? [] : plan.restore;
  const result =
    retry.next === 'wait' ? notQueued(plan.result, plan.restore) : plan.result;
  for (const log of restore) {
    await executeTSql(
      connection,
      buildRestoreLogSql({
        databaseName,
        logArn: logBackupArn(bucketName, databaseName, log.fileName),
      }),
    );
  }
  return {
    ...plan,
    ...history,
    result,
    restore,
    redoStartLsn,
    ...(retry.next === 'wait' ? { failedLogRetryAt: retry.retryAt } : {}),
    warnings: [
      ...history.unnamed.map(
        (fileName) =>
          `${oneLine(fileName)} in ${logBackupUri(bucketName, databaseName)} is not named like MAT's log backups, so MAT does not restore it.`,
      ),
      ...plan.warnings,
    ],
  };
}

/** Logs MAT planned to restore but did not send to RDS. */
function notQueued(
  { queued, ...result }: IDatabaseLogRestores,
  unsent: readonly ILogFile[],
): IDatabaseLogRestores {
  const left = (queued ?? []).filter(
    (fileName) => !unsent.some((log) => log.fileName === fileName),
  );
  return left.length > 0 ? { ...result, queued: left } : result;
}

function restorePosition(
  databaseName: string,
  position: IRestorePosition | undefined,
): bigint {
  if (!position) {
    throw new LogsCannotBeRestoredError(
      'Not on the target. Restore its full backup before its logs.',
    );
  }
  if (position.state === 'ONLINE') {
    throw new DatabaseOnlineError(
      onlineBeforeLogsMessage(databaseName, START_SERVER_OVER),
    );
  }
  if (position.state !== 'RESTORING') {
    throw new LogsCannotBeRestoredError(
      `${position.state} on the target, not RESTORING, so no log backups can be restored on top of it.`,
    );
  }
  if (position.redoStartLsn === undefined) {
    throw new Error(
      withCommands(
        'The target does not say which log it needs next: sys.master_files has no redo_start_lsn for it. Check that RDS has finished restoring its full backup, then retry this step:',
        [taskStatusCommand({ databaseName })],
      ),
    );
  }
  return position.redoStartLsn;
}
