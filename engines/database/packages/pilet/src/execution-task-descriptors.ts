/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * UI descriptors for the execution workflow tasks, Oracle's and SQL Server's.
 * The registration loop in `index.tsx` iterates this table: one entry per
 * task, naming the extra controls that task needs beyond "read the guidance,
 * click Proceed".
 *
 * `name` must match the engine's `EXECUTION_TASK_METADATA[].name` exactly —
 * it is both the tRPC subrouter key (`execution.<name>.*`) and the extension
 * slot suffix. `execution-task-descriptors.test.ts` cross-checks this table
 * against the engine's own metadata table so the two cannot drift.
 */

/**
 * The control that captures a User Task's gateway decision. One task drives a
 * BPMN branch today: `ua3AppTesting`, whose verdict picks between switching
 * over and exporting again.
 *
 * `checkbox` is for an opt-in the DBA makes alongside proceeding (no task uses
 * one since U2's test opt-in was removed); `choice` is for a task whose whole purpose is the
 * verdict, and which therefore has no plain Proceed button at all — offering
 * one would leave the DBA guessing which branch it takes.
 *
 * `primaryValue` says which boolean the emphasised button sends, because a
 * decision's polarity is not fixed: `ua3AppTesting`'s `testPassed: true` is the forward
 * branch, but a gateway could just as well loop back on `true`. The emphasised
 * button should always be the one that moves the migration on.
 */
export type DecisionControl =
  | { readonly kind: 'checkbox' }
  | { readonly kind: 'choice'; readonly primaryValue: boolean };

/**
 * The stretch of the execution workflow a task belongs to.
 *
 * These are the branches of the BPMN, not a decorative grouping: an Oracle
 * migration goes down `oraclePathA` (DataPump only) **or** `oraclePathB`
 * (DataPump + DMS), `oracleInitialLoad` is the stretch both run in common
 * (export, upload, import), and every migration ends in `oracleCutover`,
 * which both enter at AF3. Positions are numbered within a stage for that
 * reason — a single global sequence would promise one no migration actually
 * walks.
 *
 * `oraclePathA` holds only its first task (UA1). `oraclePathB` holds its first
 * task (UB1) and, after the initial load, the CDC stretch through the final
 * CDC wait (UB2 → AB3 → AF1).
 *
 * SQL Server's stages follow its workflow's paths: the native backup and
 * restore steps, the backups you take, the servers you migrate another way,
 * and the steps for the whole wave.
 */
type ExecutionStage =
  | 'oraclePathA'
  | 'oraclePathB'
  | 'oracleInitialLoad'
  | 'oracleCutover'
  | 'sqlServerAutomated'
  | 'sqlServerManualBackup'
  | 'sqlServerManual'
  | 'sqlServerWave';

export interface ExecutionTaskDescriptor {
  readonly name: string;
  readonly type: 'user' | 'async';
  /**
   * The short id an Oracle task goes by in its BPMN element ids
   * (`Activity_<shortId>`) and in issue reports, shown as a caption, never as
   * the headline: it restarts per stage and skips values (DataPump only runs
   * UA1→A1→U2→A2→AF3→UA3→F2→UF4, and UA3 keeps its letter although DataPump
   * + DMS runs it too). SQL Server's tasks have none.
   */
  readonly shortId?: string;
  readonly stage: ExecutionStage;
  /**
   * 1-based position within `stage`. See `executionTaskPosition`. Left out
   * for a task that can follow any of several of the stage's steps, such as a
   * retry, where a number would put it in one place.
   */
  readonly stageStep?: number;
  /**
   * Set where a gateway can skip this task entirely, so the position indicator
   * can say so rather than implying every step always runs.
   */
  readonly conditional?: boolean;
  /** Present only for the User Tasks with a downstream gateway. */
  readonly decision?: DecisionControl;
  /**
   * Set where a wave's database can also be sent back to export and import
   * again, so the verdict is taken per database instead of for the whole wave.
   */
  readonly offersRefresh?: boolean;
}

export const EXECUTION_TASK_DESCRIPTORS: readonly ExecutionTaskDescriptor[] = [
  // Each Oracle method's first task, before the shared initial load
  {
    name: 'ua1DbaQuiesce',
    type: 'user',
    shortId: 'UA1',
    stage: 'oraclePathA',
    stageStep: 1,
  },
  {
    name: 'ub1SourceDdl',
    type: 'user',
    shortId: 'UB1',
    stage: 'oraclePathB',
    stageStep: 1,
  },
  // The initial load: export, upload, import. Both methods run these three,
  // which is why they are their own stage rather than being counted twice.
  {
    name: 'a1DataPumpExport',
    type: 'async',
    shortId: 'A1',
    stage: 'oracleInitialLoad',
    stageStep: 1,
  },
  {
    name: 'u2UploadDmp',
    type: 'user',
    shortId: 'U2',
    stage: 'oracleInitialLoad',
    stageStep: 2,
  },
  {
    name: 'a2ImportToRds',
    type: 'async',
    shortId: 'A2',
    stage: 'oracleInitialLoad',
    stageStep: 3,
  },
  // DataPump + DMS after the import: pause the Target's triggers and jobs,
  // CDC, then its cutover gate. DataPump only goes from A2 straight to
  // `cutover`.
  {
    name: 'ub2PauseTargetTriggers',
    type: 'user',
    shortId: 'UB2',
    stage: 'oraclePathB',
    stageStep: 2,
  },
  {
    name: 'ab3StartDmsCdc',
    type: 'async',
    shortId: 'AB3',
    stage: 'oraclePathB',
    stageStep: 3,
  },
  {
    name: 'aq7ReadinessEval',
    type: 'async',
    shortId: 'AQ7',
    stage: 'oraclePathB',
    stageStep: 4,
  },
  {
    name: 'uq7CutoverApproval',
    type: 'user',
    shortId: 'UQ7',
    stage: 'oraclePathB',
    stageStep: 5,
  },
  {
    name: 'uq7qQuiesceSource',
    type: 'user',
    shortId: 'UQ7Q',
    stage: 'oraclePathB',
    stageStep: 6,
  },
  {
    name: 'af1FinalCdcWait',
    type: 'async',
    shortId: 'AF1',
    stage: 'oraclePathB',
    stageStep: 7,
  },
  // Both methods' last steps: validate, decide, switch, release. UF2A is only
  // where a failed AF3 lands, hence conditional.
  {
    name: 'uf2aReportSourceValidation',
    type: 'user',
    shortId: 'UF2A',
    stage: 'oracleCutover',
    stageStep: 1,
    conditional: true,
  },
  {
    name: 'af3DataValidation',
    type: 'async',
    shortId: 'AF3',
    stage: 'oracleCutover',
    stageStep: 2,
  },
  // testPassed true proceeds to F2, false loops back to A1. Keeps its DataPump
  // only ID, but both methods run it.
  {
    name: 'ua3AppTesting',
    type: 'user',
    shortId: 'UA3',
    stage: 'oracleCutover',
    stageStep: 3,
    decision: { kind: 'choice', primaryValue: true },
    offersRefresh: true,
  },
  {
    name: 'f2BringOnline',
    type: 'user',
    shortId: 'F2',
    stage: 'oracleCutover',
    stageStep: 4,
  },
  {
    name: 'uf4Release',
    type: 'user',
    shortId: 'UF4',
    stage: 'oracleCutover',
    stageStep: 5,
  },
  // SQL Server native backup and restore
  {
    name: 'sqlServerConnectToTarget',
    type: 'user',
    stage: 'sqlServerAutomated',
    stageStep: 1,
  },
  {
    name: 'sqlServerSetUpServers',
    type: 'user',
    stage: 'sqlServerAutomated',
    stageStep: 2,
  },
  {
    name: 'sqlServerCheckServers',
    type: 'async',
    stage: 'sqlServerAutomated',
    stageStep: 3,
  },
  {
    name: 'sqlServerFullBackup',
    type: 'async',
    stage: 'sqlServerAutomated',
    stageStep: 4,
  },
  {
    name: 'sqlServerRestore',
    type: 'async',
    stage: 'sqlServerAutomated',
    stageStep: 5,
  },
  {
    name: 'sqlServerRestoreLogs',
    type: 'async',
    stage: 'sqlServerAutomated',
    stageStep: 6,
  },
  {
    name: 'sqlServerReadyToCutOver',
    type: 'user',
    stage: 'sqlServerAutomated',
    stageStep: 7,
  },
  {
    name: 'sqlServerRetryStep',
    type: 'user',
    stage: 'sqlServerAutomated',
    conditional: true,
  },
  {
    name: 'sqlServerManualFullBackup',
    type: 'user',
    stage: 'sqlServerManualBackup',
    stageStep: 1,
  },
  {
    name: 'sqlServerMigrateToCutover',
    type: 'user',
    stage: 'sqlServerManual',
    stageStep: 1,
  },
  {
    name: 'sqlServerPrepareRds',
    type: 'user',
    stage: 'sqlServerWave',
    stageStep: 1,
  },
  {
    name: 'sqlServerStopApplications',
    type: 'user',
    stage: 'sqlServerWave',
    stageStep: 2,
  },
  {
    name: 'sqlServerFinalLogBackup',
    type: 'async',
    stage: 'sqlServerAutomated',
    stageStep: 8,
  },
  {
    name: 'sqlServerFinishRestore',
    type: 'async',
    stage: 'sqlServerAutomated',
    stageStep: 9,
  },
  {
    name: 'sqlServerManualFinalLogBackup',
    type: 'user',
    stage: 'sqlServerManualBackup',
    stageStep: 2,
  },
  {
    name: 'sqlServerFinishMigration',
    type: 'user',
    stage: 'sqlServerManual',
    stageStep: 2,
  },
  {
    name: 'sqlServerSwitchApplications',
    type: 'user',
    stage: 'sqlServerWave',
    stageStep: 3,
  },
  {
    name: 'sqlServerCleanUp',
    type: 'user',
    stage: 'sqlServerWave',
    stageStep: 4,
  },
];

/** How many numbered tasks each stage contains, counted from the table itself. */
const STAGE_TOTALS: Record<ExecutionStage, number> =
  EXECUTION_TASK_DESCRIPTORS.reduce(
    (totals, descriptor) => {
      if (descriptor.stageStep !== undefined) totals[descriptor.stage] += 1;
      return totals;
    },
    {
      oraclePathA: 0,
      oraclePathB: 0,
      oracleInitialLoad: 0,
      oracleCutover: 0,
      sqlServerAutomated: 0,
      sqlServerManualBackup: 0,
      sqlServerManual: 0,
      sqlServerWave: 0,
    },
  );

/**
 * A task's position for the caption line: "step 3 of 5" within its stage, or
 * nothing for a task with no number.
 *
 * Derived rather than stored so the total cannot fall out of step with the
 * table when a task is added — the previous numbering problem in miniature.
 */
export function executionTaskPosition(
  descriptor: ExecutionTaskDescriptor,
): { step: number; total: number } | undefined {
  if (descriptor.stageStep === undefined) return undefined;
  return {
    step: descriptor.stageStep,
    total: STAGE_TOTALS[descriptor.stage],
  };
}

/** Looked up by the glossary and by the frontend's label resolution. */
export function findExecutionTaskDescriptor(
  name: string,
): ExecutionTaskDescriptor | undefined {
  return EXECUTION_TASK_DESCRIPTORS.find((d) => d.name === name);
}

/** The extension slot the engine advertises for a task (`routes/mat.ts`). */
export function executionTaskSlot(name: string): string {
  return `mat-database:${name}`;
}
