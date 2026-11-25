/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { usesNativeBackup } from '../procedures/sqlserver-execution-settings-rules.js';
import { backedUpByMat } from '../schema/execution-settings.js';
import { ServerRestoreResultSchema } from '../schema/native-restore.js';
import { asSqlServerRecord } from '../schema/sqlserver-inventory.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import { restoreFinished } from './restore-finished.js';
import { SQLSERVER_STEPS } from './sqlserver-steps.js';
import type { IExecutionRoute, IUserStep } from './execution-route.js';

/** A server MAT backs up, one whose backups you take, or one you migrate another way. */
export type SqlServerPath = 'mat-backs-up' | 'you-back-up' | 'other';

const NATIVE_PATHS: readonly SqlServerPath[] = ['mat-backs-up', 'you-back-up'];

/**
 * The SQL Server execution workflow's tasks: the Async Tasks in the order a
 * server passes them, and the User Tasks a server is asked about only when
 * it needs them. The other User Tasks are for every server the workflow
 * hands them.
 */
export const SQLSERVER_EXECUTION_ROUTE: IExecutionRoute = {
  engine: 'sqlserver',
  pathOf: (record, mode): SqlServerPath =>
    !usesNativeBackup(record)
      ? 'other'
      : backedUpByMat({ executionMode: mode })
        ? 'mat-backs-up'
        : 'you-back-up',
  steps: [
    { prefix: SQLSERVER_STEPS.checkServers, paths: NATIVE_PATHS },
    { prefix: SQLSERVER_STEPS.fullBackup, paths: ['mat-backs-up'] },
    { prefix: SQLSERVER_STEPS.restore, paths: NATIVE_PATHS },
    { prefix: SQLSERVER_STEPS.restoreLogs, paths: NATIVE_PATHS },
    { prefix: SQLSERVER_STEPS.finalLogBackup, paths: ['mat-backs-up'] },
    { prefix: SQLSERVER_STEPS.finishRestore, paths: NATIVE_PATHS },
  ],
  userSteps: {
    // Where a failed check comes back to.
    [SQLSERVER_STEPS.setUpServers]: {
      paths: NATIVE_PATHS,
      guards: [SQLSERVER_STEPS.checkServers],
    },
    [SQLSERVER_STEPS.manualFullBackup]: {
      paths: ['you-back-up'],
      guards: [SQLSERVER_STEPS.restore],
    },
    [SQLSERVER_STEPS.manualFinalLogBackup]: {
      paths: ['you-back-up'],
      guards: [SQLSERVER_STEPS.finishRestore],
    },
  },
  // Until its restore is finished, a server's final log backup may be older
  // than what was written on the source since.
  redoneOnContinue: (entity) =>
    restoreFinished(entity)
      ? []
      : [SQLSERVER_STEPS.finalLogBackup, SQLSERVER_STEPS.finishRestore],
  finished: restoreFinished,
  targetLoaded,
  // MAT's log backup job runs on the source from the full backup to the
  // final log backup, whether MAT or you take them. A continued run forgets
  // that you took them, but the restore needed the full backups and its
  // finish the final log backups.
  syncRunning: (entity) =>
    anySucceeded(entity, [
      SQLSERVER_STEPS.fullBackup,
      SQLSERVER_STEPS.manualFullBackup,
      SQLSERVER_STEPS.restore,
    ]) &&
    !anySucceeded(entity, [
      SQLSERVER_STEPS.finalLogBackup,
      SQLSERVER_STEPS.manualFinalLogBackup,
      SQLSERVER_STEPS.finishRestore,
    ]),
  onlyAssessed: (record) =>
    asSqlServerRecord(record).migrationDatabases?.length === 0,
};

/**
 * The restore may have left databases on RDS, restoring or online, unless it
 * never ran or succeeded with none. Its output is recorded only once it has
 * succeeded for the server; one that failed, that MAT stopped part-way or that
 * is still running records none, though what it restored stays on RDS.
 */
function targetLoaded(entity: IRosterEntity): boolean {
  const restore = entity.steps[SQLSERVER_STEPS.restore];
  if (restore === undefined || restore.status === 'skipped') return false;
  if (restore.status !== 'succeeded') return true;
  const result = ServerRestoreResultSchema.safeParse(restore.output);
  return !result.success || result.data.databases.length > 0;
}

function anySucceeded(
  entity: IRosterEntity,
  steps: readonly string[],
): boolean {
  return steps.some((step) => entity.steps[step]?.status === 'succeeded');
}

/** MAT restores the server by native backup and restore, whoever backs it up. */
export function onNativePath({ path }: Pick<IRosterEntity, 'path'>): boolean {
  return (NATIVE_PATHS as readonly string[]).includes(path);
}

/** A retry page's place on the route: in front of the Async Task that failed. */
export function retryStepFor(prefix: string): IUserStep {
  return { paths: NATIVE_PATHS, guards: [prefix], failedOnly: true };
}
