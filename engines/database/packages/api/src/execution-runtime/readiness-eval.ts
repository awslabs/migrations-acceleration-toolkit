/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { DatabaseMigrationServiceClient } from '@aws-sdk/client-database-migration-service';
import { loadExecutionSettings } from '../procedures/inventory-io.js';
import {
  cdcReadinessSettings,
  MigrationExecutionSettingsSchema,
} from '../schema/execution-settings.js';
import type { IReadinessOutput } from '../schema/oracle-execution-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import { resolveDmsTaskContext, getDmsTaskIdentifiers } from './dms-cdc.js';
import {
  getDmsCdcLagWindow,
  getDmsCdcMetrics,
} from './dms-cloudwatch-metrics.js';
import { awsClientConfig } from './aws-client-config.js';

/**
 * aq7ReadinessEval (§6.5.1). Advisory only — no pass/fail threshold, just a
 * report DBA reads before approving cutover (uq7CutoverApproval). Path B
 * only: the wave's roster hands this task no Path A database, which has no
 * DMS task to read (Stage 4-5).
 *
 * `sourceCurrentScn` here is an advisory delta display only, distinct from
 * the frozen SCN F1 (af1FinalCdcWait) gates on — that one is captured at
 * quiesce time, this one is a live read taken whenever Q7 runs.
 */
export async function runReadinessEval(
  migrationId: string,
  record: IInventoryRecord,
): Promise<IReadinessOutput> {
  const settings =
    (await loadExecutionSettings(migrationId, record.dbIdentifier)) ??
    MigrationExecutionSettingsSchema.parse({ migrationId });

  const { region, credentials, taskArn } = await resolveDmsTaskContext(
    migrationId,
    record,
  );
  const client = new DatabaseMigrationServiceClient(
    awsClientConfig(region, credentials),
  );
  const { replicationTaskIdentifier, replicationInstanceIdentifier } =
    await getDmsTaskIdentifiers(client, taskArn);

  const { cdcLagSeconds, pendingChangesCount } = await getDmsCdcMetrics(
    replicationInstanceIdentifier,
    replicationTaskIdentifier,
    credentials,
    region,
  );

  // "Stable": the lag stays at or below the max for the whole sustained
  // window. CloudWatch already keeps the per-minute history, so the window is
  // read back from there rather than sampled by this one-shot task. A window
  // that does not reach back to its start (CDC started or resumed partway
  // through it) is not stable yet: the lag has not been shown to hold for that
  // long. A window of 0 compares the latest value only.
  const { lagSecondsMax, lagSustainedMinutes: windowMinutes } =
    cdcReadinessSettings(settings);
  let lagStable: boolean | null;
  let cdcLagMaxInWindowSeconds: number | null = null;
  if (windowMinutes > 0) {
    const lagWindow = await getDmsCdcLagWindow(
      replicationInstanceIdentifier,
      replicationTaskIdentifier,
      credentials,
      region,
      windowMinutes,
    );
    cdcLagMaxInWindowSeconds = lagWindow.maxLagSeconds;
    lagStable =
      lagWindow.maxLagSeconds === null
        ? null
        : lagWindow.coversWindow && lagWindow.maxLagSeconds <= lagSecondsMax;
  } else {
    lagStable = cdcLagSeconds === null ? null : cdcLagSeconds <= lagSecondsMax;
  }

  return {
    cdcLagSeconds,
    lagStable,
    cdcLagMaxInWindowSeconds,
    lagWindowMinutes: windowMinutes > 0 ? windowMinutes : null,
    pendingChangesCount,
    dmsTaskStatus: 'running',
    // Deliberately not implemented: §5.5's Q7 diagram shows an advisory
    // Source v$database.CURRENT_SCN read purely for display as a delta
    // against the DMS-applied position. It's not a gating condition (F1's
    // frozen SCN, captured separately at quiesce time, is what actually gates
    // cutover) and getting it would require a live Source DB connection
    // here — deferred.
    sourceCurrentScn: null,
    completedAt: new Date().toISOString(),
  };
}
