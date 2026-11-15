/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { TRPCError } from '@trpc/server';
import { publicProcedure } from '../init.js';
import {
  ExecutionAsyncTaskInputSchema,
  ExecutionAsyncTaskStateSchema,
  type IExecutionAsyncTaskState,
} from '../schema/execution-tasks.js';
import type { IInventoryRecord } from '../schema/inventory.js';
import type {
  IRosterEntity,
  IRosterStepResult,
  IWaveRoster,
} from '../schema/wave-roster.js';
import { TaskTokenInputSchema } from '../schema/task.js';
import { createTaskStateStore } from './task-state-store.js';
import {
  persistWhileOwned,
  registerForResume,
  runInBackground,
  runningHere,
  startHeartbeat,
} from './execution-async-task-restart.js';
import { makeGuidanceProcedure, type TaskGuidance } from './task-guidance.js';
import { mapWithConcurrency } from '../utils/concurrency.js';
import { errorMessage } from '../utils/errors.js';
import { listItem } from '../utils/markdown.js';
import { resolveExecutionRecords } from '../execution-runtime/resolve-record.js';
import {
  ensureWaveRoster,
  readWaveRoster,
  updateRosterStep,
  updateWaveRoster,
} from '../execution-runtime/wave-roster-store.js';
import {
  selectForStep,
  stepOutcome,
  summarizeStep,
  type IStepSelectionOptions,
} from '../execution-runtime/execution-route.js';
import {
  sourceHostKey,
  withSourceHostSlot,
} from '../execution-runtime/host-pool.js';

/**
 * How many of the wave's databases an Async Task works on at once when the
 * wave's config sets no `maxConcurrentEntities`. A fixed starting value, not a
 * measured one: Assessment runs at 5 (ASSESSMENT_CONCURRENCY) with the same SDK
 * mitigations these tasks now have (aws-client-config.ts). The Source hosts are
 * bounded separately, per host (SOURCE_HOST_LIMIT).
 *
 * Follow-up: derive it from what bounds it — one sqlplus child per running
 * database — as the memory available to the engine × headroom ÷ the RSS of one
 * sqlplus, computed at startup so it follows the instance size, and counted
 * across the engine rather than per wave, since two waves running at once each
 * get this many today.
 */
export const DEFAULT_MAX_CONCURRENT_ENTITIES = 5;

/** What a runner gets while it works on one database. */
export interface ExecutionRunContext {
  readonly waveId: string | undefined;
  /** Its entry on the wave's roster as its run starts. */
  readonly entity: IRosterEntity;
  /** Aborted when the task stops this database before it is done, because
   * another one failed (runsUntilStopped), or because another engine process
   * has taken the task over. */
  readonly signal: AbortSignal;
  /** Record that this database's non-idempotent work has begun — A2's Import —
   * so a failure after this point is reported as needing the Target schemas
   * dropped before a retry. */
  markImportStarted: () => Promise<void>;
  /** Run this database's heavy Source reads — A1's Export, AF3's Source-side
   * validation — once its Source host has room for them (host-pool.ts). */
  withSourceHost: <T>(work: () => Promise<T>) => Promise<T>;
}

/** The work of one Async Task for one database. Throwing fails that database
 * only; the others carry on, unless the task runs until it is stopped. */
export type ExecutionRunner<TOutput extends Record<string, unknown>> = (
  migrationId: string,
  record: IInventoryRecord,
  context: ExecutionRunContext,
) => Promise<TOutput>;

export interface IExecutionAsyncTaskOptions extends IStepSelectionOptions {
  /**
   * For a task that is safe to run again from the start. An engine restart
   * ends whatever a task was doing, and its step would otherwise wait for a
   * callback that never comes.
   */
  readonly resumeAfterRestart?: boolean;
  /**
   * For a task that runs until it is told to stop: its databases all run at
   * once whatever the wave's limit, as one left waiting would never start, and
   * the first to fail stops the others, so the failure is reported when it
   * happens rather than at the stop. A runner stopped that way returns once
   * its signal aborts; what it returns is not recorded, and its database runs
   * again on a retry.
   */
  readonly runsUntilStopped?: boolean;
  /** Runs each time the task runs, before any of its databases. */
  readonly beforeEachRun?: (
    migrationId: string,
    waveId: string | undefined,
    records: IInventoryRecord[],
  ) => Promise<void>;
  /** How many databases run at once when the wave sets no limit;
   * DEFAULT_MAX_CONCURRENT_ENTITIES by default. */
  readonly concurrency?: number;
  /** What the task's records are called in its messages. */
  readonly units?: string;
}

type RunResult<TOutput> =
  | { ok: true; output: TOutput }
  | { ok: false; error: unknown };

/** One attempt of a task at the wave's databases, as it goes. */
interface IAttempt {
  readonly token: string;
  readonly state: IExecutionAsyncTaskState;
  readonly persist: () => Promise<unknown>;
  readonly ids: readonly string[];
  readonly roster: IWaveRoster;
  readonly toRun: readonly IInventoryRecord[];
  /** Each database's result for the task so far. */
  readonly entities: Record<string, IRosterStepResult>;
  finished: number;
  /** Databases whose result could not be written to the roster. */
  readonly unrecorded: Map<string, string>;
  readonly abortOnFailure: AbortController;
  /** Aborts once another engine process runs the task, which records and calls back for it from then on. */
  readonly takenOver: AbortSignal;
  firstFailed?: string;
  /** The databases this attempt stopped when `firstFailed` failed. */
  readonly stopped: Set<string>;
}

/**
 * Factory for Async Tasks, MAT's steps, run for every database the workflow
 * hands the task: `init` records the task and returns at once, and the work
 * runs in the background.
 *
 * Which of the databases the task acts on comes from the wave roster
 * (wave-roster-store.ts, execution-route.ts): not excluded, on this task's path of
 * the engine's route, and not already succeeded on an earlier attempt, so a
 * retry re-runs only the databases that failed. `runner` does one database's
 * work; the databases run side by side and a failure in one does not stop the
 * others, unless the task stops them.
 *
 * Once every database is done, one callback goes out: `failure` when any of
 * them failed, so the workflow's retry boundary returns the wave to the User
 * Task before it and the operator decides what to do with each failed
 * database, rather than `success`, which would let it drop out of the wave
 * unnoticed. With a single database the output also carries the runner's own
 * fields at the top level.
 */
export function makeExecutionAsyncTask<TOutput extends Record<string, unknown>>(
  prefix: string,
  runner: ExecutionRunner<TOutput>,
  guidance: TaskGuidance<IExecutionAsyncTaskState>,
  options: IExecutionAsyncTaskOptions,
) {
  const {
    resumeAfterRestart = false,
    runsUntilStopped = false,
    beforeEachRun,
    concurrency,
    units = 'databases',
  } = options;
  const { ensureTasksDir, readTaskState, writeTaskState } =
    createTaskStateStore<IExecutionAsyncTaskState>(prefix);
  const errorCode = `${prefix.toUpperCase().replace(/-/g, '_')}_FAILED`;

  async function sendCallback(
    token: string,
    callback: string,
    body: Record<string, unknown>,
    takenOver: AbortSignal,
  ): Promise<void> {
    if (takenOver.aborted) return;
    try {
      const response = await fetch(callback, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, ...body }),
      });
      if (!response.ok) {
        console.error(
          `[${prefix}] Callback failed for token ${token}: ${response.status} ${response.statusText}`,
        );
      }
    } catch (callbackError) {
      console.error(
        `[${prefix}] Callback error for token ${token}:`,
        callbackError,
      );
    }
  }

  async function runAndCallback(
    token: string,
    initial: IExecutionAsyncTaskState,
  ): Promise<void> {
    const state = runningHere(initial);
    const takenOver = new AbortController();
    const persist = persistWhileOwned(
      prefix,
      token,
      state,
      initial.ownerBootId,
      { readTaskState, writeTaskState },
      takenOver,
    );
    const stopHeartbeat = startHeartbeat(
      prefix,
      token,
      state,
      persist,
      takenOver.signal,
    );

    try {
      await persist();
      const attempt = await startAttempt(
        token,
        state,
        persist,
        takenOver.signal,
      );
      const { toRun } = attempt;
      await mapWithConcurrency(
        toRun,
        runsUntilStopped
          ? toRun.length
          : (state.maxConcurrentEntities ??
              concurrency ??
              DEFAULT_MAX_CONCURRENT_ENTITIES),
        (record) => runDatabase(attempt, record),
      );
      await finishAttempt(attempt);
    } catch (error) {
      // The task as a whole could not run: its records or its roster could not
      // be read, its setup failed, or the wave is one this task cannot run.
      console.error(`[${prefix}] Error running task ${token}:`, error);
      state.status = 'failed';
      state.message = errorMessage(error);
      await persist().catch(() => {
        // Best effort state update
      });
      await recordFailureOnRoster(token, state, takenOver.signal);
      await sendCallback(
        token,
        state.callback,
        {
          status: 'failure' as const,
          error: {
            code: errorCode,
            message: errorMessage(error),
            timestamp: new Date().toISOString(),
          },
        },
        takenOver.signal,
      );
    } finally {
      stopHeartbeat();
      if (takenOver.signal.aborted) {
        console.warn(
          `[${prefix}] Stopped task ${token}, leaving its state and callback to the engine process that took it over.`,
        );
      }
    }
  }

  /**
   * Records the task as failed, with why, for each of its databases that has
   * not got through it and has no failed result yet, so the User Task in
   * front of it waits for the operator on the way back, rather than going on
   * by itself into the same failure.
   */
  async function recordFailureOnRoster(
    token: string,
    state: IExecutionAsyncTaskState,
    takenOver: AbortSignal,
  ): Promise<void> {
    if (takenOver.aborted) return;
    const completedAt = new Date().toISOString();
    try {
      await updateWaveRoster(state.migrationId, state.waveId, (roster) => {
        if (!roster) return null;
        for (const id of state.entityIds ?? []) {
          const entity = roster.entities[id];
          if (!entity) continue;
          const previous = entity.steps[prefix];
          if (
            selectForStep(entity, prefix, options).action !== 'run' ||
            previous?.status === 'succeeded' ||
            previous?.status === 'failed'
          ) {
            continue;
          }
          entity.steps[prefix] = {
            ...previous,
            status: 'failed',
            attempts: (previous?.attempts ?? 0) + 1,
            completedAt,
            message: state.message,
            errorCode,
          };
        }
        return roster;
      });
    } catch (rosterError) {
      console.error(
        `[${prefix}] Could not record the failure of task ${token} on the wave roster:`,
        rosterError,
      );
    }
  }

  /** The wave's databases as the attempt starts, with those it is to run. */
  async function startAttempt(
    token: string,
    state: IExecutionAsyncTaskState,
    persist: () => Promise<unknown>,
    takenOver: AbortSignal,
  ): Promise<IAttempt> {
    const { migrationId, waveId } = state;
    const records = await resolveExecutionRecords(migrationId, state.entityIds);
    const ids = records.map((r) => r.dbIdentifier);
    await beforeEachRun?.(migrationId, waveId, records);
    const roster = await ensureWaveRoster(
      migrationId,
      waveId,
      records,
      options.route.pathOf,
    );

    const entities: Record<string, IRosterStepResult> = {};
    for (const id of ids) {
      const recorded = roster.entities[id].steps[prefix];
      if (recorded) entities[id] = recorded;
    }
    const toRun: IInventoryRecord[] = [];
    for (const record of records) {
      const selection = selectForStep(
        roster.entities[record.dbIdentifier],
        prefix,
        options,
      );
      if (selection.action === 'run') toRun.push(record);
      if (selection.action === 'blocked') {
        // Not reachable through the workflow, which only moves on once a
        // task has succeeded for every database still on the wave. Failing
        // it here keeps the decision with the operator, where skipping it
        // would drop the database without anyone noticing.
        const previous = roster.entities[record.dbIdentifier].steps[prefix];
        entities[record.dbIdentifier] = await updateRosterStep(
          migrationId,
          waveId,
          record.dbIdentifier,
          prefix,
          {
            status: 'failed',
            attempts: (previous?.attempts ?? 0) + 1,
            completedAt: new Date().toISOString(),
            message: `${selection.blockedBy} has not succeeded for ${record.dbIdentifier}, so ${prefix} cannot run for it. Retry or exclude it at the step before.`,
            errorCode,
          },
        );
      }
    }

    state.progress = toRun.length === 0 ? 100 : 0;
    state.entities = entities;
    await persist();

    return {
      token,
      state,
      persist,
      ids,
      roster,
      toRun,
      entities,
      finished: 0,
      unrecorded: new Map(),
      abortOnFailure: new AbortController(),
      takenOver,
      stopped: new Set(),
    };
  }

  async function setStep(
    attempt: IAttempt,
    id: string,
    patch: Partial<IRosterStepResult>,
  ): Promise<void> {
    const { entities, state } = attempt;
    if (attempt.takenOver.aborted) return;
    entities[id] = await updateRosterStep(
      state.migrationId,
      state.waveId,
      id,
      prefix,
      patch,
    );
    state.entities = { ...entities };
    state.importStarted = Object.values(entities).some((e) => e.importStarted)
      ? true
      : undefined;
    state.progress = Math.round(
      (attempt.finished / Math.max(attempt.toRun.length, 1)) * 100,
    );
    await attempt.persist();
  }

  /** Marks one database running on the roster and runs `runner` for it. */
  async function runFor(
    attempt: IAttempt,
    record: IInventoryRecord,
  ): Promise<RunResult<TOutput>> {
    const id = record.dbIdentifier;
    const entity = attempt.roster.entities[id];
    const previous = entity.steps[prefix];
    try {
      await setStep(attempt, id, {
        status: 'running',
        attempts: (previous?.attempts ?? 0) + 1,
        startedAt: new Date().toISOString(),
        completedAt: undefined,
        message: undefined,
        errorCode: undefined,
        // importStarted is kept until this attempt succeeds: an earlier
        // one that wrote to the Target left it partly loaded, and a
        // retry that fails before writing has not changed that.
        output: undefined,
      });
      return {
        ok: true,
        output: await runner(attempt.state.migrationId, record, {
          waveId: attempt.state.waveId,
          entity,
          signal: AbortSignal.any([
            attempt.abortOnFailure.signal,
            attempt.takenOver,
          ]),
          markImportStarted: () =>
            setStep(attempt, id, { importStarted: true }),
          withSourceHost: (work) =>
            withSourceHostSlot(sourceHostKey(id, entity.sourceHost), work),
        }),
      };
    } catch (error) {
      return { ok: false, error };
    }
  }

  /** Runs the task for one database and records how it ended. Never rejects:
   * one database's failure, including a failure to record its result, must
   * not end the batch while the others still run. */
  async function runDatabase(
    attempt: IAttempt,
    record: IInventoryRecord,
  ): Promise<void> {
    const id = record.dbIdentifier;
    const result = await runFor(attempt, record);
    attempt.finished++;
    const wasStopped = result.ok && attempt.abortOnFailure.signal.aborted;
    if (!result.ok && runsUntilStopped && !attempt.firstFailed) {
      attempt.firstFailed = id;
      attempt.abortOnFailure.abort();
    }

    if (result.ok) {
      console.log(
        `[${prefix}] ${wasStopped ? 'Stopped' : 'Completed'} ${id} for task ${attempt.token}`,
      );
    } else {
      console.error(
        `[${prefix}] Error running ${id} for task ${attempt.token}:`,
        result.error,
      );
    }
    try {
      await setStep(attempt, id, endedStep(attempt, result, wasStopped));
      if (wasStopped) attempt.stopped.add(id);
    } catch (recordError) {
      // The work is done either way; what is lost is the record of it.
      // Say so, so the operator checks before a retry repeats it.
      console.error(
        `[${prefix}] Could not record the result of ${id} for task ${attempt.token}:`,
        recordError,
      );
      attempt.unrecorded.set(
        id,
        `${result.ok ? 'finished' : 'failed'}, but MAT could not record it (${errorMessage(recordError)}). Check this database before retrying: a retry runs ${prefix} for it again.`,
      );
    }
  }

  /** One database's result as its run ends. One MAT stopped is not done, so a
   * retry runs it again. */
  function endedStep(
    attempt: IAttempt,
    result: RunResult<TOutput>,
    wasStopped: boolean,
  ): Partial<IRosterStepResult> {
    const completedAt = new Date().toISOString();
    if (wasStopped) {
      return {
        status: 'pending',
        completedAt,
        message: `MAT stopped this when ${attempt.firstFailed} failed.`,
      };
    }
    return result.ok
      ? {
          status: 'succeeded',
          completedAt,
          importStarted: undefined,
          output: result.output,
        }
      : {
          status: 'failed',
          completedAt,
          message: errorMessage(result.error),
          errorCode,
        };
  }

  /** Records how the attempt ended, and calls the workflow back. */
  async function finishAttempt(attempt: IAttempt): Promise<void> {
    const { token, state, ids } = attempt;
    const { migrationId, waveId } = state;
    const finalRoster =
      (await readWaveRoster(migrationId, waveId)) ?? attempt.roster;
    const summary = summarizeStep(finalRoster, ids, prefix, options);
    const completedAt = new Date().toISOString();

    if (summary.failed > 0 || attempt.unrecorded.size > 0) {
      const message = failureMessage(attempt, finalRoster);
      state.status = 'failed';
      state.message = message;
      state.errorCode = errorCode;
      state.completedAt = completedAt;
      await attempt.persist();
      await sendCallback(
        token,
        state.callback,
        {
          status: 'failure' as const,
          error: { code: errorCode, message, timestamp: completedAt },
        },
        attempt.takenOver,
      );
      return;
    }

    state.status = 'completed';
    state.progress = 100;
    state.message = undefined;
    state.completedAt = completedAt;
    await attempt.persist();
    console.log(`[${prefix}] Completed task ${token}`);

    const results = Object.fromEntries(
      ids.flatMap((id) => {
        const step = finalRoster.entities[id]?.steps[prefix];
        return step ? [[id, step]] : [];
      }),
    ) as Record<string, IRosterStepResult>;
    const single = ids.length === 1 ? results[ids[0]]?.output : undefined;
    await sendCallback(
      token,
      state.callback,
      {
        status: 'success' as const,
        output: {
          ...(single ?? {}),
          summary,
          entities: Object.fromEntries(
            Object.entries(results).map(([id, r]) => [
              id,
              { status: r.status, ...(r.output ? { output: r.output } : {}) },
            ]),
          ),
          completedAt,
        },
      },
      attempt.takenOver,
    );
  }

  /**
   * Why the attempt failed. One database: its own message. Several: which
   * ones failed and why, since the operator acts on each separately — the
   * same databases summarizeStep counts as failed, less those MAT stopped,
   * which are named apart: an excluded one keeps its last failed result on
   * the roster, but is no longer one; one gone from the roster has no result
   * at all. Those whose result could not be recorded come after, with what
   * happened to them.
   */
  function failureMessage(attempt: IAttempt, roster: IWaveRoster): string {
    const { ids, unrecorded, stopped } = attempt;
    const failed: Array<[string, string]> = [
      ...ids
        .filter(
          (id) =>
            !unrecorded.has(id) &&
            !stopped.has(id) &&
            stepOutcome(roster.entities[id], prefix, options) === 'failed',
        )
        .map((id): [string, string] => [
          id,
          roster.entities[id]?.steps[prefix]?.message ?? 'Task failed',
        ]),
      ...unrecorded,
    ];
    if (ids.length === 1) return failed[0]?.[1] ?? 'Task failed';
    const stoppedIds = ids.filter((id) => stopped.has(id));
    return [
      `${failed.length} of ${ids.length} ${units} failed:`,
      ...failed.map(([id, m]) =>
        listItem(m.startsWith('- ') ? `${id}:\n${m}` : `${id}: ${m}`),
      ),
      ...(stoppedIds.length > 0
        ? [
            '',
            `MAT stopped the others when ${attempt.firstFailed} failed: ${stoppedIds.join(', ')}.`,
          ]
        : []),
    ].join('\n');
  }

  const init = publicProcedure
    .input(ExecutionAsyncTaskInputSchema)
    .mutation(async (opts) => {
      const { input, token, callback, migrationId, waveId } = opts.input;

      await ensureTasksDir();

      const taskState: IExecutionAsyncTaskState = {
        migrationId,
        ...(waveId ? { waveId } : {}),
        ...(input.entityIds ? { entityIds: input.entityIds } : {}),
        ...(input.maxConcurrentEntities
          ? { maxConcurrentEntities: input.maxConcurrentEntities }
          : {}),
        callback,
        createdAt: new Date().toISOString(),
        status: 'pending',
      };

      await writeTaskState(token, taskState);

      console.log(
        `[${prefix}] Created async task ${token} for migration ${migrationId}`,
      );

      runInBackground(prefix, runAndCallback, token, taskState);

      return {};
    });

  if (resumeAfterRestart) {
    registerForResume(prefix, readTaskState, runAndCallback);
  }

  const getGuidance = makeGuidanceProcedure(guidance, readTaskState);

  const getState = publicProcedure
    .input(TaskTokenInputSchema)
    .output(ExecutionAsyncTaskStateSchema)
    .query(async (opts) => {
      const { token } = opts.input;
      try {
        return await readTaskState(token);
      } catch {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `${prefix} task not found for token: ${token}`,
        });
      }
    });

  return { init, getState, getGuidance };
}
