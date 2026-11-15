/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  IExecutionUserTaskState,
  IUserTaskEntityView,
} from '../schema/execution-tasks.js';
import {
  DataValidationOutputSchema,
  type IDataValidationOutput,
} from '../schema/oracle-execution-tasks.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import type { EntityResults, ReportedValues } from './execution-user-tasks.js';
import { clearExportScn } from '../execution-runtime/scn-store.js';
import {
  clearAllFrozenScns,
  clearFrozenScn,
} from '../execution-runtime/frozen-scn-store.js';
import { findRecordsAcrossScopes } from './inventory-io.js';
import {
  listWaveRosters,
  summarizeSourceHosts,
} from '../execution-runtime/oracle-source-host-summary.js';
import { readWaveRoster } from '../execution-runtime/wave-roster-store.js';
import { ORACLE_STEPS } from '../execution-runtime/oracle-steps.js';

/**
 * uq7qQuiesceSource, as it starts: forgets the frozen SCN of every database it
 * is for, so the SCN AF1 freezes and gates on is always this quiesce's own.
 */
export async function forgetFrozenScns({
  migrationId,
  entityIds,
}: IExecutionUserTaskState): Promise<void> {
  if (entityIds?.length) {
    for (const entityId of entityIds) {
      await clearFrozenScn(migrationId, entityId);
    }
  } else {
    // No entity ids: AF1 still reads each database's own file, so clear them
    // all, not only the migration-wide one.
    await clearAllFrozenScns(migrationId);
  }
}

/**
 * UA3, and UB1 after a failed AB3: a database sent back to export again is
 * exported at a newer SCN, so the earlier pass's Export SCN must not survive
 * it (scn-store.ts clearExportScn).
 */
export async function forgetRefreshedExportScns(
  state: IExecutionUserTaskState,
  _reported: ReportedValues,
  results: EntityResults,
): Promise<void> {
  for (const [id, result] of Object.entries(results)) {
    if (result === 'refresh') await clearExportScn(state.migrationId, id);
  }
}

/** UA3 started without its databases sends the whole wave back with a `false` decision. */
export async function forgetExportScnsSentBack(
  state: IExecutionUserTaskState,
  reported: ReportedValues,
  results: EntityResults,
): Promise<void> {
  await forgetRefreshedExportScns(state, reported, results);
  if (Object.keys(results).length === 0 && reported.decision === false) {
    await clearExportScn(state.migrationId, undefined);
  }
}

/** A database's last comparison result from the roster, or undefined when it
 * has none that parses — an output from before a field was added still does,
 * as the new fields have defaults or are optional. */
function validationOf(
  entity: IRosterEntity,
): IDataValidationOutput | undefined {
  const step = entity.steps[ORACLE_STEPS.dataValidation];
  if (step?.status !== 'succeeded' || !step.output) return undefined;
  const parsed = DataValidationOutputSchema.safeParse(step.output);
  return parsed.success ? parsed.data : undefined;
}

/**
 * UA3, which decides on cutover from it: each database's last "Compare source
 * and target data" result, read from the roster, where af3DataValidation's
 * output is already kept.
 */
export function showValidation(
  entity: IRosterEntity,
): Partial<IUserTaskEntityView> {
  const validation = validationOf(entity);
  return validation ? { validation } : {};
}

/**
 * The entry tasks UA1 and UB1, where the operator can still make room before
 * the Export starts: the Source hosts of the wave's next A1, with their
 * expected dumps. Nothing without a roster; a database the inventory no
 * longer has is shown with no size.
 */
export async function showSourceHosts(
  state: IExecutionUserTaskState,
): Promise<Partial<IExecutionUserTaskState>> {
  const roster = await readWaveRoster(state.migrationId, state.waveId);
  if (!roster) return {};
  const { records } = await findRecordsAcrossScopes(
    state.migrationId,
    Object.keys(roster.entities),
  );
  const storageUsedGb = Object.fromEntries(
    records.map((r) => [r.dbIdentifier, r.storageUsedGb]),
  );
  const sourceHosts = summarizeSourceHosts(
    roster,
    storageUsedGb,
    await listWaveRosters(),
  );
  return sourceHosts.length > 0 ? { sourceHosts } : {};
}
