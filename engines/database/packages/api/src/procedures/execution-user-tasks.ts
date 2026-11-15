/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import {
  ExecutionUserTaskInputSchema,
  ExecutionUserTaskStateSchema,
  ProceedExecutionUserTaskInputSchema,
  ProceedExecutionUserTaskOutputSchema,
  type IExecutionUserTaskState,
  type IProceedExecutionUserTaskInput,
  type IUserTaskEntityResult,
  type IUserTaskEntityView,
} from '../schema/execution-tasks.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import { TRPCError } from '@trpc/server';
import { createTaskStateStore } from './task-state-store.js';
import {
  makeGuidanceProcedure,
  pageOf,
  type TaskGuidance,
} from './task-guidance.js';
import { escapeMarkdown } from '../utils/markdown.js';
import {
  ensureWaveRoster,
  readWaveRoster,
  updateWaveRoster,
} from '../execution-runtime/wave-roster-store.js';
import { findRecordsAcrossScopes } from './inventory-io.js';
import {
  excludedEntitiesOf,
  userStepApplies,
  type IExecutionRoute,
  type IUserStep,
} from '../execution-runtime/execution-route.js';

/** What the DBA reported when they proceeded. */
export type ReportedValues = Omit<IProceedExecutionUserTaskInput, 'token'>;

/** What was decided for each database the task was for. */
export type EntityResults = Readonly<Record<string, IUserTaskEntityResult>>;

export interface UserTaskOptions {
  /**
   * The output field the downstream BPMN gateway reads, for a User Task that
   * drives a branch (ua3AppTesting). The callback carries the decision under
   * this name as well as `decision`, as the BPMN conditions are written
   * against per-task field names (`data.Activity_UA3.output.testPassed`).
   */
  decisionField?: string;
  /**
   * The engine's route: which of the wave's databases the task is for now,
   * and what each has done.
   */
  route: IExecutionRoute;
  /**
   * Where the task stands on the route, for one whose place depends on its
   * input — a retry page for whichever Async Task failed. Without it, the
   * route's entry for its prefix.
   */
  userStepOf?: (state: IExecutionUserTaskState) => IUserStep | undefined;
  /**
   * Each database is approved or sent back to start over (`refresh`). A
   * refreshed database's task results are forgotten, so the workflow's loop
   * back runs it again; an approved one keeps them and waits here for the
   * others. The gateway's field is then true only when no database was
   * refreshed. A whole-wave `decision` without per-database ones applies to
   * every database.
   */
  refreshByDatabase?: boolean;
  /** The Async Task after which a failed database may be sent back to start
   * over (`refresh`) instead of trying it again. */
  refreshAfterFailed?: string;
  /** The Async Task a failed database may go on without (`waive`), one whose
   * result is advisory. Taking it again is `retry`. */
  waiveAfterFailed?: string;
  /** Runs as the task starts, before the workflow waits on it. */
  onInit?: (state: IExecutionUserTaskState) => Promise<void>;
  /** What the task's page shows of one database beyond its decision. */
  describeEntity?: (entity: IRosterEntity) => Partial<IUserTaskEntityView>;
  /** What the task's page shows beyond its databases, while it waits. */
  describeTask?: (
    state: IExecutionUserTaskState,
  ) => Promise<Partial<IExecutionUserTaskState>>;
  /**
   * Runs with what the DBA reported and decided, before the roster and the
   * workflow hear of it. Throwing refuses the proceed.
   */
  onProceed?: (
    state: IExecutionUserTaskState,
    reported: ReportedValues,
    results: EntityResults,
  ) => Promise<void>;
}

/** How long after `init` a task no database needs completes itself: long
 * enough for the platform to have recorded that the task waits. */
export const AUTO_PROCEED_DELAY_MS = 2_000;
const AUTO_PROCEED_CALLBACK_ATTEMPTS = 10;

/** The error code a User Task fails with when it has excluded the last
 * database on the wave. */
export const WAVE_ALL_EXCLUDED = 'WAVE_ALL_EXCLUDED';

function alreadyCompleted(): TRPCError {
  return new TRPCError({
    code: 'BAD_REQUEST',
    message: `Task already completed`,
  });
}

/** `guidance`, led while the task waits by the databases it has no inventory
 * record of. */
function withNotInInventoryNote(
  guidance: TaskGuidance<IExecutionUserTaskState>,
): TaskGuidance<IExecutionUserTaskState> {
  return async (state) => {
    const page = await pageOf(guidance, state);
    const missing =
      state?.status === 'pending' ? (state.entityIdsNotInInventory ?? []) : [];
    if (missing.length === 0) return page;
    const ids = missing.map(escapeMarkdown).join(', ');
    return `**No inventory record for ${ids}.** This step leaves out a database the inventory does not hold, and waits for you rather than going on by itself. Check the migration's inventory before you proceed: MAT's next step fails for a database it has no record of.\n\n${page}`;
  };
}

/**
 * Factory for the execution workflows' User Tasks, the DBA's steps: an
 * `{init, getState, getGuidance, proceed}` procedure group backed by its own
 * file-persisted state, keyed by `prefix`. Each database the task is for is
 * decided on its own, from the wave roster.
 */
export function makeUserTask(
  prefix: string,
  guidance: TaskGuidance<IExecutionUserTaskState>,
  options: UserTaskOptions,
) {
  const { ensureTasksDir, readTaskState, writeTaskState } =
    createTaskStateStore<IExecutionUserTaskState>(prefix);

  const init = publicProcedure
    .input(ExecutionUserTaskInputSchema)
    .mutation(async (opts) => {
      const { token, callback, migrationId, waveId, input } = opts.input;

      await ensureTasksDir();

      const taskState: IExecutionUserTaskState = {
        migrationId,
        ...(waveId ? { waveId } : {}),
        ...(input.entityIds ? { entityIds: input.entityIds } : {}),
        ...(input.failure ? { failure: input.failure } : {}),
        ...(input.retriedStep ? { retriedStep: input.retriedStep } : {}),
        callback,
        createdAt: new Date().toISOString(),
        status: 'pending',
      };

      await options.onInit?.(taskState);
      const missingIds = await joinRoster(taskState);
      if (missingIds.length > 0) taskState.entityIdsNotInInventory = missingIds;
      await writeTaskState(token, taskState);

      console.log(
        `[${prefix}] Created task ${token} for migration ${migrationId}`,
      );

      // A task no database needs now goes on by itself: a retry that came back
      // for one database would otherwise stop the wave at each task on the way
      // that is for none of them. After `init` has answered, since the
      // platform is still recording that the task waits.
      setTimeout(() => void proceedIfNoneApplies(token), AUTO_PROCEED_DELAY_MS);

      return {};
    });

  /**
   * Puts the task's databases on the roster, for those the workflow hands a
   * User Task before any Async Task (SQL Server's migrated another way, which
   * no Async Task is for). Without them the task would find none to decide
   * on, and a wave of only those would seem empty. Returns those the
   * inventory no longer has, which stay off the roster while the task waits
   * for the operator.
   */
  async function joinRoster({
    migrationId,
    waveId,
    entityIds,
  }: IExecutionUserTaskState): Promise<string[]> {
    if (!entityIds?.length) return [];
    try {
      const { records, missingIds } = await findRecordsAcrossScopes(
        migrationId,
        entityIds,
      );
      if (missingIds.length > 0) {
        console.error(
          `[${prefix}] No inventory record for ${missingIds.join(', ')}, so it stays off the wave roster.`,
        );
      }
      if (records.length > 0) {
        await ensureWaveRoster(
          migrationId,
          waveId,
          records,
          options.route.pathOf,
        );
      }
      return missingIds;
    } catch (error) {
      console.error(
        `[${prefix}] Could not put the task's databases on the wave roster:`,
        error,
      );
      return [];
    }
  }

  /** What the operator can decide for a database this task is for. */
  function choicesFor(retrying: string | undefined): IUserTaskEntityResult[] {
    if (options.refreshByDatabase) return ['completed', 'refresh', 'excluded'];
    if (!retrying) return ['completed', 'excluded'];
    return [
      'retry',
      ...(retrying === options.refreshAfterFailed ? ['refresh' as const] : []),
      ...(retrying === options.waiveAfterFailed ? ['waive' as const] : []),
      'excluded',
    ];
  }

  /**
   * Each database of the wave as this task sees it now, from the roster:
   * whether the task is for it, and if so whether it is back here because the
   * Async Task after it failed. Undefined when the wave has no roster yet.
   */
  async function entityViews(
    state: IExecutionUserTaskState,
  ): Promise<Record<string, IUserTaskEntityView> | undefined> {
    const ids = state.entityIds ?? [];
    if (ids.length === 0) return undefined;
    const roster = await readWaveRoster(state.migrationId, state.waveId);
    if (!roster) return undefined;
    const { route } = options;
    const step = options.userStepOf?.(state);
    const views: Record<string, IUserTaskEntityView> = {};
    for (const id of ids) {
      const entity = roster.entities[id];
      if (!entity) continue;
      const applicability = userStepApplies(entity, prefix, route, step);
      views[id] = {
        dbIdentifier: entity.dbIdentifier,
        engine: route.engine,
        path: entity.path,
        mode: entity.mode,
        state: entity.state,
        applies: applicability.applies,
        ...(applicability.applies
          ? {
              ...(applicability.retrying
                ? { retrying: applicability.retrying }
                : {}),
              choices: choicesFor(applicability.retrying?.step),
            }
          : { reason: applicability.reason }),
        ...(entity.excludedBy ? { excludedBy: entity.excludedBy } : {}),
        ...(entity.excludedReason
          ? { excludedReason: entity.excludedReason }
          : {}),
        ...(route.targetLoaded(entity) ? { targetLoaded: true } : {}),
        ...(route.syncRunning(entity) ? { syncRunning: true } : {}),
        ...options.describeEntity?.(entity),
      };
    }
    return views;
  }

  const getState = publicProcedure
    .input(TaskTokenInputSchema)
    .output(ExecutionUserTaskStateSchema)
    .query(async (opts) => {
      const { token } = opts.input;
      let state: IExecutionUserTaskState;
      try {
        state = await readTaskState(token);
      } catch {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `${prefix} task not found for token: ${token}`,
        });
      }
      // A completed task shows what was submitted; a pending one, the roster
      // as it is now.
      if (state.status === 'completed') return state;
      const entities = await entityViews(state);
      return {
        ...state,
        ...(entities ? { entities } : {}),
        ...(await options.describeTask?.(state)),
      };
    });

  // `getState` still 404s without the state, so the page can say it is missing.
  const getGuidance = makeGuidanceProcedure(
    withNotInInventoryNote(guidance),
    readTaskState,
  );

  /** Completes a task no database needs, as Proceed would with nothing
   * decided. Leaves it waiting when any database needs it, when one is not on
   * the roster or the roster cannot be read, and after a failure no database
   * was failed for, which going on would only repeat. Leaves it to a Proceed
   * already completing it. */
  async function proceedIfNoneApplies(token: string): Promise<void> {
    try {
      const state = await readTaskState(token);
      if (state.status !== 'pending' || state.failure) return;
      const views = await entityViews(state);
      if (
        completing.has(token) ||
        !views ||
        Object.keys(views).length < (state.entityIds?.length ?? 0) ||
        Object.values(views).some((view) => view.applies)
      ) {
        return;
      }
      console.log(
        `[${prefix}] No database needs this task now; proceeding for token ${token}`,
      );
      await complete({ token }, true);
    } catch (error) {
      console.error(
        `[${prefix}] Could not proceed by itself for token ${token}:`,
        error,
      );
    }
  }

  /** The tasks a Proceed is completing now: a second one, or the task going
   * on by itself meanwhile, would send the workflow a second callback. */
  const completing = new Set<string>();

  /** What Proceed does, and what a task no database needs does by itself
   * (`auto`). */
  async function complete(input: IProceedExecutionUserTaskInput, auto = false) {
    if (completing.has(input.token)) throw alreadyCompleted();
    completing.add(input.token);
    try {
      return await completeOnce(input, auto);
    } finally {
      completing.delete(input.token);
    }
  }

  async function completeOnce(
    input: IProceedExecutionUserTaskInput,
    auto: boolean,
  ) {
    const { token, ...reported } = input;
    const { decision, entities: submitted } = reported;

    const state = await readTaskState(token).catch(() => {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `${prefix} task not found for token: ${token}`,
      });
    });

    if (state.status !== 'pending') throw alreadyCompleted();

    // The databases this task is for now, and what was decided for each.
    // Every one of them needs a decision: the wave moves on together, so
    // proceeding with some still open would leave them behind.
    const views = await entityViews(state);
    const applicable = views
      ? Object.keys(views).filter((id) => views[id].applies)
      : (state.entityIds ?? []);
    if (submitted) {
      const notFor = Object.keys(submitted).filter(
        (id) => !applicable.includes(id),
      );
      if (notFor.length > 0) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `This task is not for ${notFor.join(', ')} now.`,
        });
      }
      const open = applicable.filter((id) => !submitted[id]);
      if (open.length > 0) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Decide every database this task is for before proceeding: ${open.join(', ')} has no decision.`,
        });
      }
      // `completed` and `retry` both mean "go on", and are taken either way;
      // the two that change what happens next must be on offer.
      const refused = Object.keys(submitted).filter((id) => {
        const result = submitted[id].result;
        return (
          (result === 'refresh' || result === 'waive') &&
          !views?.[id]?.choices?.includes(result)
        );
      });
      if (refused.length > 0) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `This task cannot ${refused
            .map((id) => `${submitted[id].result} ${id}`)
            .join(', ')} now.`,
        });
      }
    }
    const unsubmitted: IUserTaskEntityResult =
      options.refreshByDatabase && decision === false ? 'refresh' : 'completed';
    const results: Record<string, IUserTaskEntityResult> = Object.fromEntries(
      applicable.map((id) => [id, submitted?.[id]?.result ?? unsubmitted]),
    );
    // What the gateway after a refresh task reads: go on only when nothing
    // was sent back.
    const gatewayDecision = options.refreshByDatabase
      ? !Object.values(results).includes('refresh') && decision !== false
      : decision;

    await options.onProceed?.(state, reported, results);

    // Record each decision on the roster. An excluded database is taken off
    // the wave: no later task acts on it again.
    let waveEmptied = false;
    let excludedEntities: Record<string, string> | undefined;
    if (views) {
      const now = new Date().toISOString();
      const roster = await updateWaveRoster(
        state.migrationId,
        state.waveId,
        (current) => {
          if (!current) return null;
          for (const id of applicable) {
            const entity = current.entities[id];
            if (!entity) continue;
            const result = results[id];
            if (result === 'excluded') {
              entity.state = 'excluded';
              entity.excludedAt = now;
              entity.excludedBy = prefix;
              const reason = submitted?.[id]?.excludedReason?.trim();
              if (reason) entity.excludedReason = reason;
            }
            if (result === 'refresh') {
              // From the first step again, on every path; nothing of this
              // task is kept either, so it is asked again on the way back.
              entity.steps = {};
              continue;
            }
            if (result === 'retry') {
              // Not recorded: the database comes back here if the Async
              // Task fails again, and to a task in front of it once it has
              // run again.
              continue;
            }
            const waived = options.waiveAfterFailed;
            if (result === 'waive' && waived) {
              entity.steps[waived] = {
                ...entity.steps[waived],
                status: 'succeeded',
                attempts: entity.steps[waived]?.attempts ?? 0,
                completedAt: now,
                waived: true,
                message: `Went on without it at ${prefix}: ${entity.steps[waived]?.message ?? 'it failed'}`,
              };
            }
            entity.steps[prefix] = {
              status: 'succeeded',
              attempts: (entity.steps[prefix]?.attempts ?? 0) + 1,
              completedAt: now,
              output: { result },
            };
          }
          return current;
        },
      );
      const onWave = Object.values(roster?.entities ?? {});
      waveEmptied =
        onWave.length > 0 && onWave.every((e) => e.state === 'excluded');
      if (roster) excludedEntities = excludedEntitiesOf(roster);
      state.entities = Object.fromEntries(
        Object.entries(views).map(([id, view]) => [
          id,
          results[id] ? { ...view, result: results[id] } : view,
        ]),
      );
    }

    const resultsOutput = Object.fromEntries(
      Object.entries(results).map(([id, result]) => [id, { result }]),
    );

    const proceededAt = new Date().toISOString();
    state.status = 'completed';
    state.proceededAt = proceededAt;
    if (auto) state.autoProceeded = true;
    await writeTaskState(token, state);

    console.log(`[${prefix}] Proceeded for token ${token}`);

    // Nothing is left for the wave to migrate. Reported as this task's
    // failure, which no boundary event catches, so the wave ends here as
    // `failed` — re-runnable — rather than walking every later task with an
    // empty table and ending `completed`. It still carries the excluded
    // databases, so the Platform marks them before the wave fails.
    const failure = waveEmptied
      ? {
          token,
          status: 'failure' as const,
          output: { excludedEntities },
          error: {
            code: WAVE_ALL_EXCLUDED,
            message:
              'Every database on this wave is excluded, so the wave ends here as failed. Re-run the wave to bring a database back.',
            timestamp: proceededAt,
          },
        }
      : undefined;

    // Proceed reports a failed callback; a task completing itself tries
    // again, since nobody is there to press the button a second time.
    for (
      let attempt = 1;
      attempt <= (auto ? AUTO_PROCEED_CALLBACK_ATTEMPTS : 1);
      attempt++
    ) {
      if (attempt > 1) {
        await new Promise((resolve) =>
          setTimeout(resolve, AUTO_PROCEED_DELAY_MS),
        );
      }
      try {
        const response = await fetch(state.callback, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            failure ?? {
              token,
              status: 'success' as const,
              output: {
                proceededAt,
                ...(gatewayDecision !== undefined
                  ? { decision: gatewayDecision }
                  : {}),
                // Same value under the name this task's downstream gateway
                // condition reads — see UserTaskOptions.decisionField.
                ...(gatewayDecision !== undefined && options.decisionField
                  ? { [options.decisionField]: gatewayDecision }
                  : {}),
                ...(views ? { entities: resultsOutput } : {}),
                ...(excludedEntities ? { excludedEntities } : {}),
              },
            },
          ),
        });

        if (!response.ok) {
          console.error(
            `[${prefix}] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
          );
        } else {
          console.log(`[${prefix}] Callback successful for token ${token}`);
          break;
        }
      } catch (error) {
        console.error(`[${prefix}] Callback error for token ${token}:`, error);
      }
    }

    return {
      success: true,
      proceededAt,
      decision: gatewayDecision,
      ...(views ? { entities: resultsOutput } : {}),
      ...(waveEmptied ? { waveEnded: true } : {}),
    };
  }

  const proceed = publicProcedure
    .input(ProceedExecutionUserTaskInputSchema)
    .output(ProceedExecutionUserTaskOutputSchema)
    .mutation((opts) => complete(opts.input));

  return { init, getState, getGuidance, proceed };
}
