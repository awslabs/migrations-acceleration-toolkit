/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { ORACLE_DATA_PUMP_AND_DMS } from '../assessment-workflows/types.js';
import type { IRosterEntity, IWaveRoster } from '../schema/wave-roster.js';
import type { IWaveRosterSummaryOutput } from '../schema/oracle-wave-roster-summary.js';
import {
  firstPendingStep,
  userStepApplies,
  type IExecutionRoute,
} from './execution-route.js';
import { ORACLE_STEPS } from './oracle-steps.js';

/** Path A is DataPump only, Path B DataPump + DMS. */
export type OraclePath = 'A' | 'B';

const DATA_PUMP_ONLY_PATH: OraclePath = 'A';
const DMS_CDC_PATH: OraclePath = 'B';
const BOTH_PATHS: readonly OraclePath[] = [DATA_PUMP_ONLY_PATH, DMS_CDC_PATH];

/** The Target holds this database's data: its Import started or finished. */
function targetLoaded(entity: IRosterEntity): boolean {
  const imported = entity.steps[ORACLE_STEPS.importToRds];
  return imported?.status === 'succeeded' || imported?.importStarted === true;
}

/** Its DMS replication task is running: AB3 started it and AF1 has not
 * stopped it. */
function cdcRunning(entity: IRosterEntity): boolean {
  return (
    entity.steps[ORACLE_STEPS.startDmsCdc]?.status === 'succeeded' &&
    entity.steps[ORACLE_STEPS.finalCdcWait]?.status !== 'succeeded'
  );
}

/**
 * The Oracle execution workflow's tasks: the Async Tasks in the order a
 * database passes them, and the User Tasks in front of them (the retry
 * boundaries in oracle.execution.bpmn), with the Paths each one is for.
 */
export const ORACLE_EXECUTION_ROUTE: IExecutionRoute = {
  engine: 'oracle',
  pathOf: (record): OraclePath =>
    record.recMigrationStrategy === ORACLE_DATA_PUMP_AND_DMS
      ? DMS_CDC_PATH
      : DATA_PUMP_ONLY_PATH,
  steps: [
    { prefix: ORACLE_STEPS.dataPumpExport, paths: BOTH_PATHS },
    { prefix: ORACLE_STEPS.importToRds, paths: BOTH_PATHS },
    { prefix: ORACLE_STEPS.startDmsCdc, paths: [DMS_CDC_PATH] },
    { prefix: ORACLE_STEPS.readinessEval, paths: [DMS_CDC_PATH] },
    { prefix: ORACLE_STEPS.finalCdcWait, paths: [DMS_CDC_PATH] },
    { prefix: ORACLE_STEPS.dataValidation, paths: BOTH_PATHS },
  ],
  userSteps: {
    [ORACLE_STEPS.sourceDdl]: {
      paths: [DMS_CDC_PATH],
      guards: [ORACLE_STEPS.dataPumpExport, ORACLE_STEPS.startDmsCdc],
    },
    [ORACLE_STEPS.dbaQuiesce]: {
      paths: [DATA_PUMP_ONLY_PATH],
      guards: [ORACLE_STEPS.dataPumpExport],
    },
    [ORACLE_STEPS.uploadDmp]: {
      paths: BOTH_PATHS,
      guards: [ORACLE_STEPS.importToRds],
    },
    [ORACLE_STEPS.pauseTargetTriggers]: {
      paths: [DMS_CDC_PATH],
      guards: [ORACLE_STEPS.startDmsCdc],
    },
    [ORACLE_STEPS.cutoverApproval]: {
      paths: [DMS_CDC_PATH],
      guards: [ORACLE_STEPS.readinessEval, ORACLE_STEPS.finalCdcWait],
    },
    [ORACLE_STEPS.quiesceSource]: {
      paths: [DMS_CDC_PATH],
      guards: [ORACLE_STEPS.finalCdcWait],
    },
    [ORACLE_STEPS.reportSourceValidation]: {
      paths: BOTH_PATHS,
      guards: [ORACLE_STEPS.dataValidation],
    },
    [ORACLE_STEPS.appTesting]: { paths: BOTH_PATHS, guards: [] },
    [ORACLE_STEPS.bringOnline]: { paths: BOTH_PATHS, guards: [] },
    [ORACLE_STEPS.release]: { paths: BOTH_PATHS, guards: [] },
  },
  targetLoaded,
  syncRunning: cdcRunning,
};

/**
 * What waveRosterSummary reports: per branch the workflow can skip, how many
 * of the wave's databases still need it. Excluded databases never count, and
 * neither do ones past the branch already — so on a retry back to the entry
 * only the Paths of the databases that failed are offered again.
 */
export function countEligible(
  roster: IWaveRoster,
  entityIds: readonly string[],
): IWaveRosterSummaryOutput['eligible'] {
  const active = entityIds
    .map((id) => roster.entities[id])
    .filter((e): e is IRosterEntity => !!e && e.state === 'active');
  const notDone = (e: IRosterEntity, prefix: string) =>
    e.steps[prefix]?.status !== 'succeeded';
  const entryFor = (prefix: string) =>
    active.filter(
      (e) => userStepApplies(e, prefix, ORACLE_EXECUTION_ROUTE).applies,
    ).length;
  return {
    // The entries count who the task is for, so a database a failed AB3 sent
    // back is offered UB1 again, and one already past its entry is not.
    UB1: entryFor(ORACLE_STEPS.sourceDdl),
    UA1: entryFor(ORACLE_STEPS.dbaQuiesce),
    AB3: active.filter(
      (e) => e.path === DMS_CDC_PATH && notDone(e, ORACLE_STEPS.finalCdcWait),
    ).length,
    A1: active.filter((e) => notDone(e, ORACLE_STEPS.dataPumpExport)).length,
    AQ7: active.filter(
      (e) =>
        firstPendingStep(e, ORACLE_EXECUTION_ROUTE) ===
        ORACLE_STEPS.readinessEval,
    ).length,
  };
}
