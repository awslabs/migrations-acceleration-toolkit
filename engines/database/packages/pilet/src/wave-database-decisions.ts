/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The per-database decisions on an execution User Task page, kept apart from
 * the component so the rules can be tested without a DOM.
 *
 * A User Task's state lists every database of the wave (the engine reads it
 * from the wave roster). For each one the task is for, the operator decides:
 * carry on, run the Async Task that failed for it again, or exclude it from
 * the wave. The wave moves on together, so every one of them needs a decision
 * before the task can be submitted.
 */
import type { ValidationOutput } from './validation-summary';

/** One database's row as the engine reports it (UserTaskEntityViewSchema). */
export interface WaveDatabaseRow {
  dbIdentifier: string;
  engine: 'oracle' | 'sqlserver';
  /** Oracle's `A` or `B`; SQL Server's `mat-backs-up`, `you-back-up` or `other`. */
  path: string;
  mode: 'dba' | 'hybrid';
  state: 'active' | 'excluded';
  applies: boolean;
  reason?: 'excluded' | 'not-on-path' | 'not-due';
  retrying?: { step: string; message?: string; importStarted?: boolean };
  excludedBy?: string;
  excludedReason?: string;
  targetLoaded?: boolean;
  syncRunning?: boolean;
  /** What can be decided for it; absent from an engine that predates it. */
  choices?: DatabaseDecisionResult[];
  result?: DatabaseDecisionResult;
  /** Its last comparison result, on the task that decides on cutover (UA3). */
  validation?: ValidationOutput;
}

/** `refresh` is "export and import again": UA3 (03 §2.4), and UB1 after a
 * failed AB3. `waive` is UQ7's "go on without the readiness report" after a
 * failed AQ7. */
export type DatabaseDecisionResult =
  | 'completed'
  | 'retry'
  | 'excluded'
  | 'refresh'
  | 'waive';

/** What the operator has entered for one database so far. */
export interface DatabaseDecision {
  result: DatabaseDecisionResult;
  excludedReason?: string;
}

/** The databases this task is for now, in the wave's order. */
export function applicableRows(
  rows: Record<string, WaveDatabaseRow>,
): Array<[string, WaveDatabaseRow]> {
  return Object.entries(rows).filter(([, row]) => row.applies);
}

/**
 * Where each row starts: Retry for a database that is back here because its
 * Async Task failed, Continue for the rest. Excluding is never a default.
 *
 * A database whose comparison did not pass starts with no decision (06 §6.16):
 * Continue there switches the application to a Target that did not match, so
 * it has to be chosen, not left in place.
 */
export function initialDecisions(
  rows: Record<string, WaveDatabaseRow>,
): Record<string, DatabaseDecision> {
  return Object.fromEntries(
    applicableRows(rows)
      .filter(([, row]) => !comparisonFailed(row))
      .map(([id, row]) => [
        id,
        { result: row.retrying ? 'retry' : 'completed' },
      ]),
  );
}

/** Its last comparison did not pass. */
export function comparisonFailed(row: WaveDatabaseRow): boolean {
  return row.validation !== undefined && !row.validation.overallPassed;
}

/** Choosing this for the row is confirmed first: carrying on to cutover with
 * a comparison that did not pass. */
export function needsCutoverConfirmation(
  row: WaveDatabaseRow,
  result: DatabaseDecisionResult,
): boolean {
  return result === 'completed' && comparisonFailed(row);
}

export interface DecisionProblems {
  /** Applicable databases with no decision. */
  undecided: string[];
  /** Excluded without a reason. */
  missingReason: string[];
}

export function decisionProblems(
  rows: Record<string, WaveDatabaseRow>,
  decisions: Record<string, DatabaseDecision>,
): DecisionProblems {
  const problems: DecisionProblems = {
    undecided: [],
    missingReason: [],
  };
  for (const [id] of applicableRows(rows)) {
    const decision = decisions[id];
    if (!decision) problems.undecided.push(id);
    else if (
      decision.result === 'excluded' &&
      !decision.excludedReason?.trim()
    ) {
      problems.missingReason.push(id);
    }
  }
  return problems;
}

export function hasProblems(problems: DecisionProblems): boolean {
  return problems.undecided.length > 0 || problems.missingReason.length > 0;
}

/**
 * Whether these decisions exclude the last databases left on the wave. The
 * engine then ends the wave as failed instead of moving on, so the page warns
 * before the operator confirms. On a completed task, pass each row's own
 * `result` to tell whether that is how it ended.
 */
export function leavesWaveEmpty(
  rows: Record<string, WaveDatabaseRow>,
  decisions: Record<string, Pick<DatabaseDecision, 'result'> | undefined>,
): boolean {
  const all = Object.entries(rows);
  return (
    all.length > 0 &&
    all.every(
      ([id, row]) =>
        row.state === 'excluded' ||
        (row.applies && decisions[id]?.result === 'excluded'),
    )
  );
}

/** The `entities` the engine's `proceed` takes (ProceedExecutionUserTaskInputSchema). */
export function buildProceedEntities(
  rows: Record<string, WaveDatabaseRow>,
  decisions: Record<string, DatabaseDecision>,
): Record<string, { result: DatabaseDecisionResult; excludedReason?: string }> {
  return Object.fromEntries(
    applicableRows(rows).map(([id]) => {
      const decision = decisions[id] ?? { result: 'completed' as const };
      return [
        id,
        decision.result === 'excluded'
          ? {
              result: 'excluded' as const,
              excludedReason: decision.excludedReason?.trim(),
            }
          : { result: decision.result },
      ];
    }),
  );
}

/** `a1-data-pump-export` → `a1DataPumpExport`, `sql-server-restore` →
 * `sqlServerRestore`: the key its labels live under. */
export function taskNameOfPrefix(prefix: string): string {
  return prefix.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}
