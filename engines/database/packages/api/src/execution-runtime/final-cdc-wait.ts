/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DatabaseMigrationServiceClient } from '@aws-sdk/client-database-migration-service';
import {
  runSqlInline,
  buildConnectString,
} from '../oracle-collector/sqlplus-executor.js';
import { sanitizeProjectName } from '../procedures/generate-iac.js';
import type { IFinalCdcWaitOutput } from '../schema/oracle-execution-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  describeCdcTaskForGate,
  ensureDmsCdcRunning,
  getDmsTaskIdentifiers,
  resolveDmsTaskContext,
  stopDmsCdc,
} from './dms-cdc.js';
import { getDmsCdcMetrics } from './dms-cloudwatch-metrics.js';
import { loadFrozenScn, saveFrozenScn } from './frozen-scn-store.js';
import { getOracleSourceDbSecret } from './source-db-secret.js';
import {
  buildQueryCurrentScnSql,
  parseScnFromOutput,
} from './datapump-plsql-templates.js';
import { awsClientConfig } from './aws-client-config.js';
import { getTargetDbSecret } from './target-db-secret.js';
import { readCfnStackOutputs } from './cfn-outputs.js';
import { buildTargetConnectString } from './target-connection.js';
import { STATUS_QUERY_TIMEOUT_MS } from './poll-window.js';
import {
  buildAppliedPositionSql,
  hasReachedScn,
  parseAppliedPosition,
  type AppliedPosition,
} from './dms-applied-position.js';
import { errorMessage } from '../utils/errors.js';
import { sleep } from '../utils/sleep.js';

const POLL_INTERVAL_MS = 10_000;
const MAX_POLL_ATTEMPTS = 360; // 1 hour at the default interval

/**
 * What counts as caught up for a replication task without the recovery table,
 * once the source is quiesced and the lag should trend to zero as pending
 * changes clear. Stricter than the readiness check's max CDC lag, which allows
 * a sustained non-zero lag.
 */
const NEAR_ZERO_LAG_SECONDS = 5;

/**
 * af1FinalCdcWait (§6.5.2). The blocking cutover gate: waits until CDC has
 * applied everything up to the frozen SCN, then stops the replication task.
 *
 * The gate compares two SOURCE SCNs: the frozen SCN taken after quiesce (every
 * application commit is at or below it) and the commit SCN of the last
 * transaction DMS has applied, which DMS keeps in the Target's
 * "awsdms_txn_state" while the task runs (dms-applied-position.ts). Once the
 * second reaches the first, every application commit is on the Target. DMS
 * writes that table only when it writes to the Target, so after quiesce it is
 * the status table (ControlTablesSettings.StatusTableEnabled, written about
 * once a minute) that carries the position past the frozen SCN. Commits outside
 * the migration do not: DMS skips them before they reach the Target. MAT
 * never writes to the Source itself.
 *
 * A task deployed before TaskRecoveryTableEnabled has no such table. For it the
 * gate falls back to CloudWatch's `pending = 0 AND lag ≈ 0`, and says so in
 * the output: that heuristic was measured passing while a committed row was
 * still unapplied, so it is a weaker gate than the SCN.
 *
 * Path B only: the wave's roster hands this task no Path A database, which
 * has no CDC task to wait for or stop (Stage 4-5).
 */
export async function runFinalCdcWait(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IFinalCdcWaitOutput> {
  const { region, credentials, taskArn } = await resolveDmsTaskContext(
    migrationId,
    record,
  );

  let frozenScn = await loadFrozenScn(migrationId, record.dbIdentifier);
  // Checked before the task is resumed: the gate compares it as a number, and
  // a value saved before UQ7Q's input was checked can still hold anything.
  if (frozenScn && !/^\d{1,20}$/.test(frozenScn)) {
    throw new Error(
      `The frozen SCN recorded for ${record.dbIdentifier} (migration ${migrationId}) is '${frozenScn}', which is not an SCN: ` +
        `it must be digits only. Go back to UQ7Q and enter the Source's CURRENT_SCN again, with no commas or spaces.`,
    );
  }
  if (!frozenScn) {
    // Hybrid mode: MAT reads & freezes the Source CURRENT_SCN itself right
    // after quiesce (§5.5's Q7/F1 sequence) — uq7qQuiesceSource's guidance
    // tells the DBA this happens automatically, so this is where it
    // actually happens, the first time af1FinalCdcWait runs post-quiesce.
    const projectName = sanitizeProjectName(record.dbIdentifier);
    const sourceSecret = await getOracleSourceDbSecret(
      projectName,
      credentials,
      region,
    );
    const connectString = buildConnectString(
      sourceSecret.username,
      sourceSecret.password,
      sourceSecret.host,
      sourceSecret.port,
      sourceSecret.connectType,
      sourceSecret.connectValue,
    );
    const scnResult = await runSqlInline(
      connectString,
      buildQueryCurrentScnSql(),
    );
    const scn = parseScnFromOutput(scnResult.stdout);
    if (!scn) {
      throw new Error(
        `Could not read the Source's frozen CURRENT_SCN at quiesce (migration ${migrationId})`,
      );
    }
    await saveFrozenScn(migrationId, record.dbIdentifier, scn);
    frozenScn = scn;
  }
  const client = new DatabaseMigrationServiceClient(
    awsClientConfig(region, credentials),
  );
  const { replicationTaskIdentifier, replicationInstanceIdentifier } =
    await getDmsTaskIdentifiers(client, taskArn);

  // On a retry the task may already be stopped (an earlier AF1 stopped it and
  // then failed); its position would never reach this quiesce's frozen SCN.
  const { resumed: resumedCdc } = await ensureDmsCdcRunning(client, taskArn);
  if (resumedCdc) {
    console.log(
      `[af1FinalCdcWait] Resumed the stopped replication task ${taskArn} for ${record.dbIdentifier} (migration ${migrationId})`,
    );
  }

  const readApplied = makeAppliedPositionReader(
    sanitizeProjectName(record.dbIdentifier),
    replicationTaskIdentifier,
    credentials,
    region,
  );

  let cdcLagSeconds: number | null = null;
  let pendingChangesCount: number | null = null;
  let appliedScn: string | null = null;
  let lastUnreadable: string | null = null;
  let gateBasis: 'applied-scn' | 'metrics' = 'applied-scn';
  const warnings: string[] = [];
  let gateCleared = false;

  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    // Recorded on every poll for the output and the failure message; it only
    // decides the gate when there is no recovery table to read.
    const metrics = await getDmsCdcMetrics(
      replicationInstanceIdentifier,
      replicationTaskIdentifier,
      credentials,
      region,
    );
    cdcLagSeconds = metrics.cdcLagSeconds;
    pendingChangesCount = metrics.pendingChangesCount;

    if (gateBasis === 'applied-scn') {
      const position = await readApplied();
      if (position.kind === 'no-table') {
        gateBasis = 'metrics';
        warnings.push(
          `The replication task has no recovery table ("awsdms_txn_state" on the Target), so MAT could not check that DMS applied everything up to the frozen SCN ${frozenScn}. It fell back to CloudWatch lag and pending changes, which can read as caught up while the last changes are still in flight. Turn on TargetMetadata.TaskRecoveryTableEnabled for this task (it is on in IaC generated from now on), and check the Target before F2.`,
        );
      } else if (position.kind === 'scn') {
        appliedScn = position.scn;
        lastUnreadable = null;
        if (hasReachedScn(position.scn, frozenScn)) {
          gateCleared = true;
          break;
        }
      } else {
        lastUnreadable =
          position.kind === 'no-row'
            ? 'the recovery table has no row for this task yet'
            : position.detail;
      }
    }

    if (
      gateBasis === 'metrics' &&
      pendingChangesCount === 0 &&
      cdcLagSeconds !== null &&
      cdcLagSeconds <= NEAR_ZERO_LAG_SECONDS
    ) {
      gateCleared = true;
      break;
    }
    await sleep(POLL_INTERVAL_MS);
  }

  if (!gateCleared) {
    // A look at the task itself, so a dead one is not reported as a quiet
    // Source. Best-effort: not being able to describe it must not replace the
    // gate's own failure.
    let taskNote: string | undefined;
    try {
      taskNote = await describeCdcTaskForGate(client, taskArn);
    } catch {
      taskNote = undefined;
    }
    throw new Error(
      gateBasis === 'metrics'
        ? `F1 cutover gate for migration ${migrationId} did not clear within the polling window (last observed: pending=${pendingChangesCount}, lag=${cdcLagSeconds}s)` +
            (taskNote ? `. ${taskNote}` : '')
        : notReachedMessage(
            migrationId,
            frozenScn,
            appliedScn,
            lastUnreadable,
            taskNote,
          ),
    );
  }

  const gateClearedAt = new Date().toISOString();
  await stopDmsCdc(migrationId, record);
  const stoppedAt = new Date().toISOString();

  return {
    frozenScn,
    gateBasis,
    appliedScn,
    cdcLagSeconds,
    pendingChangesCount,
    gateClearedAt,
    stoppedAt,
    completedAt: stoppedAt,
    ...(resumedCdc ? { resumedCdc } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Reads the applied position from the Target on each call. The connect string
 * is built on the first call and kept; any failure, building it included, is an
 * `unreadable` position for that poll, not an error: the gate keeps waiting and
 * reports the last reason if it never clears.
 */
function makeAppliedPositionReader(
  projectName: string,
  replicationTaskIdentifier: string,
  credentials: Awaited<ReturnType<typeof resolveDmsTaskContext>>['credentials'],
  region: string,
): () => Promise<AppliedPosition> {
  let target: { connectString: string; controlSchema: string } | undefined;
  return async () => {
    try {
      if (!target) {
        const secret = await getTargetDbSecret(projectName, credentials, region);
        const rdsOutputs = await readCfnStackOutputs(
          `${projectName}-rds`,
          credentials,
          region,
        );
        target = {
          connectString: buildTargetConnectString(secret, rdsOutputs),
          // DMS puts its control tables in the schema the Target endpoint
          // connects as, the RDS master user (migration-sync-stack.ts.template's
          // ControlSchema note).
          controlSchema: secret.username,
        };
      }
      const result = await runSqlInline(
        target.connectString,
        buildAppliedPositionSql(target.controlSchema, replicationTaskIdentifier),
        { timeout: STATUS_QUERY_TIMEOUT_MS },
      );
      return parseAppliedPosition(result.stdout);
    } catch (error) {
      return {
        kind: 'unreadable',
        detail: errorMessage(error),
      };
    }
  };
}

function notReachedMessage(
  migrationId: string,
  frozenScn: string,
  appliedScn: string | null,
  lastUnreadable: string | null,
  /** What DMS reports about the task, when it is not plainly running. Comes
   * before the advice about the status table, which does not apply to a task
   * that is not replaying. */
  taskNote?: string,
): string {
  const where = lastUnreadable
    ? `MAT could not read how far DMS has applied (${lastUnreadable})${appliedScn ? `; the last position it read was SCN ${appliedScn}` : ''}.`
    : `DMS has applied the Source up to SCN ${appliedScn}.`;
  return (
    `F1 cutover gate for migration ${migrationId} did not clear within the polling window: the frozen SCN is ${frozenScn}, and ${where} ` +
    (taskNote ? `${taskNote} Otherwise: ` : '') +
    `DMS only moves this position when it writes to the Target. After quiesce nothing in the migration is left to apply, so it moves through the status table ("awsdms_status"), which DMS writes about once a minute when the task's ControlTablesSettings.StatusTableEnabled is on. ` +
    `Commits to tables outside the migration do not move it: DMS skips them. If the position has stopped moving, check that setting on the task. A task deployed from IaC generated before it was on needs it turned on (stop the task, change its settings, resume it; the IaC README has the steps) before you re-run this task. MAT does not write to the Source itself.`
  );
}
