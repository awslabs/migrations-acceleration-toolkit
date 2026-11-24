/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { ORACLE_DATA_PUMP_AND_DMS } from '../assessment-workflows/types.js';
import { cdcReadinessSettings } from '../schema/execution-settings.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { readLiveDmsTask } from '../execution-runtime/dms-cdc.js';
import { mapWithConcurrency } from '../utils/concurrency.js';
import { errorMessage } from '../utils/errors.js';
import { DEFAULT_MAX_CONCURRENT_ENTITIES } from './execution-async-tasks.js';
import type {
  IDatabaseStartingOver,
  IExecutionSettingsRules,
} from './execution-settings-rules.js';
import { ORACLE_STEPS } from '../execution-runtime/oracle-steps.js';
import {
  scopedDmsUnsupportedTypeTableCount,
  scopedTablesWithoutPk,
} from './oracle-dms-scope.js';

function usesDmsCdc(record: IInventoryRecord): boolean {
  return record.recMigrationStrategy === ORACLE_DATA_PUMP_AND_DMS;
}

/**
 * The database runs DataPump + DMS CDC, but DMS cannot carry some of its
 * tables correctly, so MAT never runs DMS CDC over them itself. The customer
 * migrates by hand and decides how to handle them. The assessment picks this
 * path when minimal cutover downtime is required (migration-decision.ts), and
 * a strategy overridden to it in Review recommended migration is locked the
 * same way. Two causes:
 *  - Tables without a primary key: DMS cannot reliably apply their UPDATEs and
 *    DELETEs.
 *  - Tables with a column type DMS does not replicate (BFILE, ROWID, UROWID,
 *    ANYDATA, REF, user-defined types): DMS writes NULL to that column for
 *    every row it applies during CDC, without failing the task. A count that
 *    was not collected (an inventory from before the Collector counted it, or
 *    one filled in by hand with the column blank) locks too: unknown must not
 *    read as "none".
 * Both are counted in the migration schemas only, the ones DMS CDC replicates
 * (oracle-dms-scope.ts).
 */
function hybridLockReason(record: IInventoryRecord): string | undefined {
  if (!usesDmsCdc(record)) return undefined;
  if (scopedTablesWithoutPk(record) > 0) {
    return 'which has tables without a primary key, so DMS CDC cannot replicate it reliably';
  }
  const dmsUnsupported = scopedDmsUnsupportedTypeTableCount(record);
  if (dmsUnsupported === undefined) {
    return 'whose tables with a column type DMS does not replicate were not counted';
  }
  if (dmsUnsupported > 0) {
    return 'which has tables with a column type DMS does not replicate, so DMS CDC would write NULL into those columns';
  }
  return undefined;
}

/**
 * Start over runs the Import again before CDC: a DMS task left running from
 * the last run would write into the Target under it. The roster cannot tell (a
 * task stopped by hand still reads as running there, and one AB3 started
 * before it failed does not), so DMS is asked, for each database whose last
 * run reached AB3.
 */
async function checkStartOver(
  migrationId: string,
  startingOver: readonly IDatabaseStartingOver[],
): Promise<void> {
  const reachedCdc = startingOver
    .filter(
      ({ entity }) =>
        !!entity.steps[ORACLE_STEPS.startDmsCdc] &&
        entity.steps[ORACLE_STEPS.finalCdcWait]?.status !== 'succeeded',
    )
    .map(({ record }) => record);
  const live = await mapWithConcurrency(
    reachedCdc,
    DEFAULT_MAX_CONCURRENT_ENTITIES,
    async (record) => {
      try {
        const task = await readLiveDmsTask(migrationId, record);
        return task
          ? `${record.dbIdentifier} (${task.status}: ${task.taskArn})`
          : undefined;
      } catch (error) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Could not check whether the DMS task from the last run of ${record.dbIdentifier} is still running, so Start over is refused: ${errorMessage(error)}`,
          cause: error,
        });
      }
    },
  );
  const stillRunning = live.filter((entry): entry is string => !!entry);
  if (stillRunning.length > 0) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message:
        `The DMS task from the last run is still running for: ${stillRunning.join(', ')}. ` +
        'Start over imports into the Target again, and the task would keep writing into it. ' +
        'Stop it (aws dms stop-replication-task --replication-task-arn <ARN>), wait until DMS reports it stopped, then submit again.',
    });
  }
}

export const ORACLE_EXECUTION_SETTINGS_RULES = {
  strategySettings: [
    {
      key: 'cdcReadiness',
      name: 'CDC readiness thresholds',
      usedBy: usesDmsCdc,
      withDefaults: cdcReadinessSettings,
    },
  ],
  hybridLockReason,
  // MAT's Import and data validation connect to it, over a path built by hand
  // where MAT runs in AWS.
  targetConnection: (_record, inAws) => (inAws ? 'none' : 'client-vpn'),
  // The workflow takes one branch per wave after Deploy infrastructure.
  mixedModesRefusal:
    'The Oracle databases of a wave cannot mix Hybrid data migration Yes and No. Use the Wave column to move the Oracle databases of one kind to another wave.',
  checkStartOver,
  submitOutput: () => ({}),
} satisfies IExecutionSettingsRules;
