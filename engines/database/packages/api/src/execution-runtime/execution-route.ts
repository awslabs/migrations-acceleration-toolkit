/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { IInventoryRecord } from '../schema/inventory.js';
import type { SourceEngine } from '../schema/source-engine.js';
import type { IRosterEntity, IWaveRoster } from '../schema/wave-roster.js';

type RosterMode = IRosterEntity['mode'];

/**
 * How an engine's workflow takes each database through its tasks. A database
 * reaches an Async Task only after every earlier one on its own path has
 * succeeded for it.
 */
export interface IExecutionRoute {
  readonly engine: SourceEngine;
  /** The path a database takes in its mode, recorded on the roster when it
   * joins the wave. */
  readonly pathOf: (
    record: Pick<IInventoryRecord, 'recMigrationStrategy'>,
    mode: RosterMode,
  ) => string;
  /** The Async Tasks in the order a database passes them, with the paths each acts on. */
  readonly steps: ReadonlyArray<{
    readonly prefix: string;
    readonly paths: readonly string[];
  }>;
  /**
   * The User Tasks, with the paths each one is for and the Async Tasks it
   * stands in front of — on the way in, or as the place a failed one comes
   * back to. An empty list is a task after the last Async Task. A User Task
   * the table does not know is for every database on the wave.
   */
  readonly userSteps: Readonly<Record<string, IUserStep>>;
  /** The Async Tasks a database continued on a run again does again. */
  readonly redoneOnContinue?: (entity: IRosterEntity) => readonly string[];
  /** Its migration finished on an earlier run, and continuing leaves its
   * Target as it is, without what the Source wrote since. */
  readonly finished?: (entity: IRosterEntity) => boolean;
  /** The Target holds this database's data from an earlier run. */
  readonly targetLoaded: (entity: IRosterEntity) => boolean;
  /** Its change sync still runs, so it cannot leave the wave as it is. */
  readonly syncRunning: (entity: IRosterEntity) => boolean;
  /** It has nothing of this database to migrate, so it only assesses it. */
  readonly onlyAssessed?: (record: IInventoryRecord) => boolean;
}

/** Where a User Task stands on a route. */
export interface IUserStep {
  /** The paths it is for. */
  readonly paths: readonly string[];
  /** The Async Tasks it stands in front of. */
  readonly guards: readonly string[];
  /** Only for the databases the Async Task it stands in front of failed for:
   * a retry page, which the others need not decide on. */
  readonly failedOnly?: boolean;
}

/** Which of the databases it is given a task acts on. */
export interface IStepSelectionOptions {
  readonly route: IExecutionRoute;
  /**
   * Runs the databases that succeeded on an earlier attempt again too, for a
   * task that checks what is there each time rather than repeating its work.
   */
  readonly rerunsSucceeded?: boolean;
}

type StepSelection =
  /** Not done yet for this database: run it. */
  | { action: 'run' }
  /** Already succeeded, on an earlier attempt of this task. */
  | { action: 'done' }
  | { action: 'excluded' }
  /** The task does not apply to this database's path. */
  | { action: 'not-on-path' }
  /** An earlier task has not succeeded for this database. */
  | { action: 'blocked'; blockedBy: string };

function stepOf(route: IExecutionRoute, prefix: string) {
  const index = route.steps.findIndex((s) => s.prefix === prefix);
  if (index < 0) throw new Error(`Unknown execution task ${prefix}.`);
  return { index, step: route.steps[index] };
}

/** What task `prefix` does with one database on the roster. */
export function selectForStep(
  entity: IRosterEntity,
  prefix: string,
  { route, rerunsSucceeded = false }: IStepSelectionOptions,
): StepSelection {
  if (entity.state === 'excluded') return { action: 'excluded' };
  const { index, step } = stepOf(route, prefix);
  if (!step.paths.includes(entity.path)) return { action: 'not-on-path' };
  if (!rerunsSucceeded && entity.steps[prefix]?.status === 'succeeded') {
    return { action: 'done' };
  }
  const unmet = route.steps
    .slice(0, index)
    .find(
      (earlier) =>
        earlier.paths.includes(entity.path) &&
        entity.steps[earlier.prefix]?.status !== 'succeeded',
    );
  return unmet
    ? { action: 'blocked', blockedBy: unmet.prefix }
    : { action: 'run' };
}

type StepOutcome = 'succeeded' | 'failed' | 'skipped' | 'excluded';

/**
 * How task `prefix` ended for one of its databases. One gone from the roster
 * (its file was rewritten underneath the task) has no result to count, so it
 * cannot have succeeded.
 */
export function stepOutcome(
  entity: IRosterEntity | undefined,
  prefix: string,
  selection: IStepSelectionOptions,
): StepOutcome {
  if (!entity) return 'failed';
  const { action } = selectForStep(entity, prefix, selection);
  if (action === 'excluded') return 'excluded';
  if (action === 'not-on-path') return 'skipped';
  return entity.steps[prefix]?.status === 'succeeded' ? 'succeeded' : 'failed';
}

interface StepSummary {
  total: number;
  succeeded: number;
  failed: number;
  /** Not on this task's path. */
  skipped: number;
  excluded: number;
}

/** Counts of the wave's databases by their result for task `prefix`. */
export function summarizeStep(
  roster: IWaveRoster,
  entityIds: readonly string[],
  prefix: string,
  selection: IStepSelectionOptions,
): StepSummary {
  const summary: StepSummary = {
    total: entityIds.length,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    excluded: 0,
  };
  for (const id of entityIds) {
    summary[stepOutcome(roster.entities[id], prefix, selection)]++;
  }
  return summary;
}

/** The first Async Task on the database's path it has not succeeded at yet. */
export function firstPendingStep(
  entity: IRosterEntity,
  route: IExecutionRoute,
): string | undefined {
  return route.steps.find(
    (s) =>
      s.paths.includes(entity.path) &&
      entity.steps[s.prefix]?.status !== 'succeeded',
  )?.prefix;
}

type UserStepApplicability =
  | { applies: false; reason: 'excluded' | 'not-on-path' | 'not-due' }
  /** `retrying` is set when the Async Task this one guards failed for it. */
  | {
      applies: true;
      retrying?: { step: string; message?: string; importStarted?: boolean };
    };

/**
 * Whether User Task `prefix` is for this database now: it is on the wave and
 * on the task's path, and the next thing it has to do is what the task stands
 * in front of. On the way in that is every database of the path; when a
 * failed Async Task sends the wave back, only the ones that failed. For a
 * task the route does not list, every database on the wave. `step` is where
 * the task stands on the route, when that is not the route's entry for its
 * prefix.
 */
export function userStepApplies(
  entity: IRosterEntity,
  prefix: string,
  route: IExecutionRoute,
  step: IUserStep | undefined = route.userSteps[prefix],
): UserStepApplicability {
  if (entity.state === 'excluded')
    return { applies: false, reason: 'excluded' };
  if (!step) return { applies: true };
  if (!step.paths.includes(entity.path)) {
    return { applies: false, reason: 'not-on-path' };
  }
  const pending = firstPendingStep(entity, route);
  const decided = entity.steps[prefix]?.status === 'succeeded';
  // A database this task has already let through is not asked again while it
  // waits for others sent back to an earlier step, unless the Async Task it
  // stands in front of then failed for it.
  const due =
    step.guards.length === 0
      ? pending === undefined && !decided
      : pending !== undefined &&
        step.guards.includes(pending) &&
        (!decided || entity.steps[pending]?.status === 'failed');
  const last = pending ? entity.steps[pending] : undefined;
  if (!due || (step.failedOnly && last?.status !== 'failed')) {
    return { applies: false, reason: 'not-due' };
  }
  return last?.status === 'failed'
    ? {
        applies: true,
        retrying: {
          step: pending as string,
          ...(last.message ? { message: last.message } : {}),
          ...(last.importStarted ? { importStarted: true } : {}),
        },
      }
    : { applies: true };
}

/**
 * The wave's excluded databases, each with when it was excluded, for the
 * Platform: every one, not just what changed, so a database brought back on a
 * re-run drops out. The board subtracts one from a card only if it was
 * excluded before the card started.
 */
export function excludedEntitiesOf(
  roster: IWaveRoster,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(roster.entities)
      .filter(([, entity]) => entity.state === 'excluded')
      .map(([id, entity]) => [id, entity.excludedAt ?? roster.createdAt]),
  );
}
