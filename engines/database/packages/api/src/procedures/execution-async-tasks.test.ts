/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IExecutionAsyncTaskState } from '../schema/execution-tasks.js';
import type { IWaveRoster } from '../schema/wave-roster.js';

const { mockResolveExecutionRecords } = vi.hoisted(() => ({
  mockResolveExecutionRecords: vi.fn(),
}));
vi.mock('../execution-runtime/resolve-record.js', () => ({
  resolveExecutionRecords: mockResolveExecutionRecords,
}));

import {
  DEFAULT_MAX_CONCURRENT_ENTITIES,
  makeExecutionAsyncTask,
  type ExecutionRunner,
  type IExecutionAsyncTaskOptions,
} from './execution-async-tasks.js';
import {
  ABANDONED_AFTER_MS,
  registerForResume,
  resumeExecutionAsyncTasks,
} from './execution-async-task-restart.js';
import { createTaskStateStore } from './task-state-store.js';
import { ORACLE_EXECUTION_ROUTE } from '../execution-runtime/oracle-execution-route.js';
import {
  userStepApplies,
  type IExecutionRoute,
} from '../execution-runtime/execution-route.js';
import {
  ensureWaveRoster,
  readWaveRoster,
  updateRosterStep,
  updateWaveRoster,
} from '../execution-runtime/wave-roster-store.js';
import {
  TASK_CALLBACK,
  startTask,
  taskCaller,
  useTaskTestEnv,
} from './task-state-store.test-support.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
const WAVE_ID = '11111111-1111-1111-1111-111111111111';
const PATH_B = 'oracle-data-pump-and-aws-dms';

function record(
  dbIdentifier: string,
  strategy = 'oracle-data-pump',
): IInventoryRecord {
  return { dbIdentifier, recMigrationStrategy: strategy } as IInventoryRecord;
}

/** Oracle's route with `prefix` as its one Async Task, for every database: a
 * task the workflows do not have. */
function routeThrough(prefix: string): IExecutionRoute {
  return { ...ORACLE_EXECUTION_ROUTE, steps: [{ prefix, paths: ['A', 'B'] }] };
}

function taskFor(
  prefix: string,
  runner: ExecutionRunner<Record<string, unknown>>,
  options: IExecutionAsyncTaskOptions = { route: ORACLE_EXECUTION_ROUTE },
) {
  const { init, getState } = makeExecutionAsyncTask(
    prefix,
    runner,
    '',
    options,
  );
  return taskCaller({ init, getState });
}

const env = useTaskTestEnv();

beforeEach(() => {
  mockResolveExecutionRecords.mockReset();
});

/** Start the task for `records` and return the callback body once it is sent. */
async function run(
  caller: ReturnType<typeof taskFor>,
  records: IInventoryRecord[],
  maxConcurrentEntities?: number,
) {
  mockResolveExecutionRecords.mockResolvedValue(records);
  const callsBefore = env.callbacks().length;
  const token = await startTask(caller, MIGRATION_ID, {
    waveId: WAVE_ID,
    entityIds: records.map((r) => r.dbIdentifier),
    ...(maxConcurrentEntities ? { maxConcurrentEntities } : {}),
  });
  await vi.waitFor(
    () => {
      expect(env.callbacks().length).toBeGreaterThan(callsBefore);
    },
    { timeout: 10_000 },
  );
  const body = env.callbacks().at(-1)!;
  return { token, body, state: await caller.getState({ token }) };
}

describe('makeExecutionAsyncTask', () => {
  it('runs every database of the wave and reports each one', async () => {
    const runner = vi.fn(async (_m: string, r: IInventoryRecord) => ({
      dmp: `${r.dbIdentifier}.dmp`,
    }));
    const caller = taskFor('a1-data-pump-export', runner);

    const { body, state } = await run(caller, [
      record('orcl-a'),
      record('orcl-b'),
    ]);

    expect(runner).toHaveBeenCalledTimes(2);
    expect(body.status).toBe('success');
    expect(body.output.summary).toEqual({
      total: 2,
      succeeded: 2,
      failed: 0,
      skipped: 0,
      excluded: 0,
    });
    expect(body.output.entities['orcl-b']).toEqual({
      status: 'succeeded',
      output: { dmp: 'orcl-b.dmp' },
    });
    // Several databases: no single output to put at the top level.
    expect(body.output.dmp).toBeUndefined();
    expect(state.status).toBe('completed');
    expect(state.entities?.['orcl-a']).toMatchObject({
      status: 'succeeded',
      attempts: 1,
    });
  });

  it("keeps a single database's output at the top level, as before waves held several", async () => {
    const caller = taskFor('a1-data-pump-export', async () => ({
      dmp: 'one.dmp',
    }));

    const { body } = await run(caller, [record('orcl-a')]);

    expect(body.output.dmp).toBe('one.dmp');
    expect(body.output.summary.succeeded).toBe(1);
  });

  it('leaves out of the failure message a database excluded after it failed', async () => {
    const failing = taskFor('a1-data-pump-export', async () => {
      throw new Error('AccessDenied');
    });
    await run(failing, [record('orcl-a'), record('orcl-b')]);
    await updateWaveRoster(MIGRATION_ID, WAVE_ID, (current) => {
      if (!current) return null;
      current.entities['orcl-b'].state = 'excluded';
      return current;
    });

    const { body } = await run(failing, [record('orcl-a'), record('orcl-b')]);

    expect(body.error.message).toBe(
      '1 of 2 databases failed:\n- orcl-a: AccessDenied',
    );
  });

  it('carries on with the other databases when one fails, then reports failure naming it', async () => {
    const runner = vi.fn(async (_m: string, r: IInventoryRecord) => {
      if (r.dbIdentifier === 'orcl-b') throw new Error('ORA-27072: disk full');
      return {};
    });
    const caller = taskFor('a1-data-pump-export', runner);

    const { body, state } = await run(caller, [
      record('orcl-a'),
      record('orcl-b'),
      record('orcl-c'),
    ]);

    expect(runner).toHaveBeenCalledTimes(3);
    expect(body.status).toBe('failure');
    expect(body.error.code).toBe('A1_DATA_PUMP_EXPORT_FAILED');
    expect(body.error.message).toBe(
      '1 of 3 databases failed:\n- orcl-b: ORA-27072: disk full',
    );
    expect(state.status).toBe('failed');
    expect(state.message).toBe(body.error.message);
    const roster = await readWaveRoster(MIGRATION_ID, WAVE_ID);
    expect(roster?.entities['orcl-a'].steps['a1-data-pump-export'].status).toBe(
      'succeeded',
    );
    expect(
      roster?.entities['orcl-b'].steps['a1-data-pump-export'],
    ).toMatchObject({
      status: 'failed',
      message: 'ORA-27072: disk full',
    });
  });

  it("reports a single database's failure in its own words", async () => {
    const caller = taskFor('a1-data-pump-export', async () => {
      throw new Error('ORA-31626: job does not exist');
    });

    const { body } = await run(caller, [record('orcl-a')]);

    expect(body.error.message).toBe('ORA-31626: job does not exist');
  });

  it('fails a task that cannot run on the roster, so the User Task in front waits on the retry', async () => {
    const records = [record('orcl-a'), record('orcl-b')];
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      records,
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await updateWaveRoster(MIGRATION_ID, WAVE_ID, (current) => {
      if (!current) return null;
      for (const entity of Object.values(current.entities)) {
        entity.steps['ua1-dba-quiesce'] = { status: 'succeeded', attempts: 1 };
      }
      current.entities['orcl-b'].state = 'excluded';
      return current;
    });
    const caller = taskFor('a1-data-pump-export', async () => ({}), {
      route: ORACLE_EXECUTION_ROUTE,
      beforeEachRun: async () => {
        throw new Error('setup failed');
      },
    });

    await run(caller, records);

    const roster = (await readWaveRoster(MIGRATION_ID, WAVE_ID)) as IWaveRoster;
    expect(
      userStepApplies(
        roster.entities['orcl-a'],
        'ua1-dba-quiesce',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({
      applies: true,
      retrying: { step: 'a1-data-pump-export', message: 'setup failed' },
    });
    expect(
      roster.entities['orcl-b'].steps['a1-data-pump-export'],
    ).toBeUndefined();
  });

  it('re-runs only the databases that failed on a retry', async () => {
    let failB = true;
    const runner = vi.fn(async (_m: string, r: IInventoryRecord) => {
      if (r.dbIdentifier === 'orcl-b' && failB) throw new Error('boom');
      return {};
    });
    const caller = taskFor('a1-data-pump-export', runner);
    const records = [record('orcl-a'), record('orcl-b')];
    await run(caller, records);
    runner.mockClear();
    failB = false;

    const { body } = await run(caller, records);

    expect(runner.mock.calls.map((c) => c[1].dbIdentifier)).toEqual(['orcl-b']);
    expect(body.status).toBe('success');
    expect(body.output.summary.succeeded).toBe(2);
    const roster = await readWaveRoster(MIGRATION_ID, WAVE_ID);
    expect(
      roster?.entities['orcl-b'].steps['a1-data-pump-export'].attempts,
    ).toBe(2);
  });

  it('leaves out an excluded database', async () => {
    const runner = vi.fn(async () => ({}));
    const records = [record('orcl-a'), record('orcl-b')];
    // Both export, then orcl-b is excluded the way a User Task will.
    await run(
      taskFor('a1-data-pump-export', async () => ({})),
      records,
    );
    await updateWaveRoster(MIGRATION_ID, WAVE_ID, (current) => {
      if (!current) return null;
      current.entities['orcl-b'].state = 'excluded';
      return current;
    });

    const { body } = await run(taskFor('a2-import-to-rds', runner), records);

    expect(runner.mock.calls.map((c) => c[1].dbIdentifier)).toEqual(['orcl-a']);
    expect(body.output.summary).toMatchObject({ succeeded: 1, excluded: 1 });
  });

  it('does nothing for databases not on the task Path, and still succeeds', async () => {
    const runner = vi.fn(async () => ({}));
    const caller = taskFor('ab3-start-dms-cdc', runner);

    const { body } = await run(caller, [record('orcl-a')]);

    expect(runner).not.toHaveBeenCalled();
    expect(body.status).toBe('success');
    expect(body.output.summary).toMatchObject({ total: 1, skipped: 1 });
  });

  it('fails a database whose earlier task has not succeeded, without running it', async () => {
    const runner = vi.fn(async () => ({}));
    const caller = taskFor('a2-import-to-rds', runner);

    const { body } = await run(caller, [record('orcl-a')]);

    expect(runner).not.toHaveBeenCalled();
    expect(body.status).toBe('failure');
    expect(body.error.message).toMatch(
      /a1-data-pump-export has not succeeded for orcl-a/,
    );
  });

  it('runs a shared task for both Paths of a mixed wave, and a Path B task for Path B only', async () => {
    const records = [record('orcl-a'), record('orcl-b', PATH_B)];
    const export1 = vi.fn(async () => ({}));
    await run(taskFor('a1-data-pump-export', export1), records);
    await run(
      taskFor('a2-import-to-rds', async () => ({})),
      records,
    );
    const cdc = vi.fn(async () => ({}));

    const { body } = await run(taskFor('ab3-start-dms-cdc', cdc), records);

    expect(export1).toHaveBeenCalledTimes(2);
    expect(cdc.mock.calls.map((c) => c[1].dbIdentifier)).toEqual(['orcl-b']);
    expect(body.output.summary).toMatchObject({ succeeded: 1, skipped: 1 });
  });

  it('runs AF3 for Path A and refuses it for a Path B database not yet through CDC', async () => {
    const records = [record('orcl-a'), record('orcl-b', PATH_B)];
    for (const prefix of ['a1-data-pump-export', 'a2-import-to-rds']) {
      await run(
        taskFor(prefix, async () => ({})),
        records,
      );
    }
    const validate = vi.fn(async () => ({}));

    // The workflow only reaches AF3 once Path B is through AF1 (06 D-1, W). If
    // it ever got here sooner, Path B fails rather than being skipped.
    const { body } = await run(
      taskFor('af3-data-validation', validate),
      records,
    );

    expect(validate.mock.calls.map((c) => c[1].dbIdentifier)).toEqual([
      'orcl-a',
    ]);
    expect(body.error.message).toMatch(
      /orcl-b: ab3-start-dms-cdc has not succeeded/,
    );
  });

  it("reports which database's Import had started when it failed", async () => {
    await run(
      taskFor('a1-data-pump-export', async () => ({})),
      [record('orcl-a'), record('orcl-b')],
    );
    const caller = taskFor('a2-import-to-rds', async (_m, r, context) => {
      if (r.dbIdentifier === 'orcl-b') {
        await context.markImportStarted();
        throw new Error('ORA-39126');
      }
      return {};
    });

    const { state } = await run(caller, [record('orcl-a'), record('orcl-b')]);

    expect(state.importStarted).toBe(true);
    expect(state.entities?.['orcl-b'].importStarted).toBe(true);
    expect(state.entities?.['orcl-a'].importStarted).toBeUndefined();
  });

  it("clears a previous attempt's Import flag when the database is tried again", async () => {
    await run(
      taskFor('a1-data-pump-export', async () => ({})),
      [record('orcl-a')],
    );
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-a',
      'a2-import-to-rds',
      {
        status: 'failed',
        attempts: 1,
        importStarted: true,
      },
    );

    const { state } = await run(
      taskFor('a2-import-to-rds', async () => ({})),
      [record('orcl-a')],
    );

    expect(state.entities?.['orcl-a']).toMatchObject({
      status: 'succeeded',
      attempts: 2,
    });
    expect(state.entities?.['orcl-a'].importStarted).toBeUndefined();
    expect(state.importStarted).toBeUndefined();
  });

  it('waits for every database and names the one whose result could not be recorded', async () => {
    let releaseA!: () => void;
    const aMayFinish = new Promise<void>((r) => (releaseA = r));
    const caller = taskFor('a1-data-pump-export', async (_m, r) => {
      if (r.dbIdentifier === 'orcl-b') {
        // Its own result write now fails: the database is off the roster.
        await updateWaveRoster(MIGRATION_ID, WAVE_ID, (current) => {
          delete current!.entities['orcl-b'];
          return current;
        });
        releaseA();
        return {};
      }
      await aMayFinish;
      return {};
    });

    const { body, state } = await run(caller, [
      record('orcl-a'),
      record('orcl-b'),
    ]);

    expect(body.status).toBe('failure');
    expect(body.error.message).toMatch(
      /orcl-b: finished, but MAT could not record it/,
    );
    expect(body.error.message).not.toMatch(/orcl-a/);
    // The callback came after orcl-a was done, not as soon as orcl-b broke.
    const roster = await readWaveRoster(MIGRATION_ID, WAVE_ID);
    expect(
      roster?.entities['orcl-a'].steps['a1-data-pump-export'],
    ).toMatchObject({
      status: 'succeeded',
    });
    expect(state.progress).toBeLessThanOrEqual(100);
  });

  it("keeps a previous attempt's Import flag when the retry fails before writing to the Target", async () => {
    await run(
      taskFor('a1-data-pump-export', async () => ({})),
      [record('orcl-a')],
    );
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-a',
      'a2-import-to-rds',
      {
        status: 'failed',
        attempts: 1,
        importStarted: true,
      },
    );

    const { state } = await run(
      taskFor('a2-import-to-rds', async () => {
        throw new Error('manifest missing');
      }),
      [record('orcl-a')],
    );

    expect(state.entities?.['orcl-a']).toMatchObject({
      status: 'failed',
      attempts: 2,
      importStarted: true,
    });
    expect(state.importStarted).toBe(true);
  });

  describe('concurrency', () => {
    /**
     * A runner that records how many databases were inside it at once. Each
     * one stays until `together` are inside (or a second passes), then a little
     * longer, so a limit that let more in would be seen doing so.
     */
    function counting(together: number, wrap?: 'source-host') {
      let inside = 0;
      const seen = { max: 0 };
      const runner: ExecutionRunner<Record<string, unknown>> = async (
        _m,
        _r,
        context,
      ) => {
        const work = async () => {
          inside++;
          seen.max = Math.max(seen.max, inside);
          const until = Date.now() + 1000;
          while (inside < together && Date.now() < until) {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
          inside--;
          return {};
        };
        return wrap ? context.withSourceHost(work) : work();
      };
      return { runner, seen };
    }

    const four = ['orcl-a', 'orcl-b', 'orcl-c', 'orcl-d'].map((id) =>
      record(id),
    );

    const six = [
      'orcl-a',
      'orcl-b',
      'orcl-c',
      'orcl-d',
      'orcl-e',
      'orcl-f',
    ].map((id) => record(id));

    it('runs at most DEFAULT_MAX_CONCURRENT_ENTITIES at once when the wave sets no limit', async () => {
      expect(DEFAULT_MAX_CONCURRENT_ENTITIES).toBe(5);
      const { runner, seen } = counting(5);
      await run(taskFor('a1-data-pump-export', runner), six);
      expect(seen.max).toBe(5);
    });

    it("lets the wave's maxConcurrentEntities raise the limit above the default", async () => {
      const { runner, seen } = counting(6);
      await run(taskFor('a1-data-pump-export', runner), six, 6);
      expect(seen.max).toBe(6);
    });

    it("keeps to the wave's maxConcurrentEntities", async () => {
      const { runner, seen } = counting(2);
      await run(taskFor('a1-data-pump-export', runner), four, 2);
      expect(seen.max).toBe(2);
    });

    it('runs at most two Source-heavy reads on one Source host', async () => {
      await run(
        taskFor('a1-data-pump-export', async () => ({})),
        four,
      );
      await updateWaveRoster(MIGRATION_ID, WAVE_ID, (current) => {
        if (!current) return null;
        for (const entity of Object.values(current.entities)) {
          entity.sourceHost = 'source-ec2-a';
          entity.steps = {};
        }
        return current;
      });
      const { runner, seen } = counting(2, 'source-host');

      await run(taskFor('a1-data-pump-export', runner), four);

      expect(seen.max).toBe(2);
    });
  });
});

describe('a task that runs until it is stopped', () => {
  it('names only the databases this attempt stopped', async () => {
    const runner = vi.fn<ExecutionRunner<Record<string, unknown>>>(
      async (_m, r, { signal }) => {
        if (r.dbIdentifier === 'orcl-b') {
          throw new Error('RDS keeps failing the same log');
        }
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          signal.addEventListener('abort', () => resolve());
        });
        return {};
      },
    );
    const caller = taskFor('it-stops-again', runner, {
      route: routeThrough('it-stops-again'),
      rerunsSucceeded: true,
      runsUntilStopped: true,
    });
    const records = [record('orcl-a'), record('orcl-b'), record('orcl-c')];
    await run(caller, records, 1);
    await updateWaveRoster(MIGRATION_ID, WAVE_ID, (roster) => {
      if (roster) roster.entities['orcl-a'].state = 'excluded';
      return roster;
    });

    const { body } = await run(caller, records);

    expect(body.error.message).toContain('orcl-b');
    expect(body.error.message).toContain('orcl-c');
    expect(body.error.message).not.toContain('orcl-a');
  });

  it('stops the others as soon as one fails, whatever the wave limit, and runs them all on a retry', async () => {
    const cutover = new AbortController();
    const runner = vi.fn<ExecutionRunner<Record<string, unknown>>>(
      async (_m, r, { signal }) => {
        if (r.dbIdentifier === 'orcl-b' && !cutover.signal.aborted) {
          throw new Error('RDS keeps failing the same log');
        }
        await new Promise<void>((resolve) => {
          const stop = AbortSignal.any([signal, cutover.signal]);
          if (stop.aborted) resolve();
          stop.addEventListener('abort', () => resolve());
        });
        return {};
      },
    );
    const caller = taskFor('it-until-stopped', runner, {
      route: routeThrough('it-until-stopped'),
      rerunsSucceeded: true,
      runsUntilStopped: true,
    });
    const records = [record('orcl-a'), record('orcl-b'), record('orcl-c')];

    const { body } = await run(caller, records, 1);

    const roster = await readWaveRoster(MIGRATION_ID, WAVE_ID);
    expect(roster?.entities['orcl-b'].steps['it-until-stopped'].status).toBe(
      'failed',
    );
    for (const stopped of ['orcl-a', 'orcl-c']) {
      expect(body.error.message).toContain(stopped);
      expect(roster?.entities[stopped].steps['it-until-stopped']).toMatchObject(
        {
          status: 'pending',
          message: expect.stringContaining('orcl-b'),
        },
      );
    }

    runner.mockClear();
    cutover.abort();
    const retry = await run(caller, records);

    expect(runner).toHaveBeenCalledTimes(3);
    expect(retry.body.status).toBe('success');
  });

  it('runs every database again each time for a task that checks what is there', async () => {
    const runner = vi.fn(async () => ({}));
    const caller = taskFor('it-checks', runner, {
      route: routeThrough('it-checks'),
      rerunsSucceeded: true,
    });
    const records = [record('orcl-a'), record('orcl-b')];

    await run(caller, records);
    await run(caller, records);

    expect(runner).toHaveBeenCalledTimes(4);
  });

  it('picks the databases to run after its setup has changed the roster', async () => {
    const runner = vi.fn(async () => ({}));
    const caller = taskFor('it-starts-afresh', runner, {
      route: routeThrough('it-starts-afresh'),
      beforeEachRun: async (m, waveId) => {
        await updateWaveRoster(m, waveId, (roster) => {
          for (const entity of Object.values(roster?.entities ?? {})) {
            entity.steps = {};
          }
          return roster;
        });
      },
    });

    await run(caller, [record('orcl-a')]);
    const { state } = await run(caller, [record('orcl-a')]);

    expect(runner).toHaveBeenCalledTimes(2);
    expect(state.entities?.['orcl-a']).toMatchObject({
      status: 'succeeded',
      attempts: 1,
    });
  });
});

describe('after an engine restart', () => {
  const TOKEN = '0b5f8a52-3c1e-4d7a-9f60-2e8d4c1b7a93';
  const resumed = vi.fn<ExecutionRunner<Record<string, unknown>>>(
    async () => ({}),
  );
  const notResumed = vi.fn(async () => ({}));
  makeExecutionAsyncTask('it-resumed', resumed, '', {
    route: routeThrough('it-resumed'),
    resumeAfterRestart: true,
  });
  makeExecutionAsyncTask('it-not-resumed', notResumed, '', {
    route: routeThrough('it-not-resumed'),
  });
  const resumedTasks =
    createTaskStateStore<IExecutionAsyncTaskState>('it-resumed');
  /** When MAT runs a task of its own again, without the task around it. */
  const runChecked = vi.fn(async () => {});
  registerForResume(
    'it-checked',
    createTaskStateStore<IExecutionAsyncTaskState>('it-checked').readTaskState,
    runChecked,
  );

  /** A task state as an engine that stopped left it. */
  async function taskLeft(
    prefix: string,
    state: Partial<IExecutionAsyncTaskState> = {},
    token = TOKEN,
  ): Promise<void> {
    await createTaskStateStore<IExecutionAsyncTaskState>(prefix).writeTaskState(
      token,
      {
        migrationId: MIGRATION_ID,
        waveId: WAVE_ID,
        entityIds: ['orcl-a', 'orcl-b'],
        callback: TASK_CALLBACK,
        createdAt: '2026-10-26T01:00:00.000Z',
        status: 'running',
        ...state,
      },
    );
  }

  const statusOf = async (token = TOKEN) =>
    (await resumedTasks.readTaskState(token)).status;

  beforeEach(() => {
    resumed.mockClear();
    notResumed.mockClear();
    runChecked.mockClear();
    mockResolveExecutionRecords.mockResolvedValue([
      record('orcl-a'),
      record('orcl-b'),
    ]);
  });

  it('runs a resumable task again for the databases it had not finished, and calls its step back', async () => {
    await taskLeft('it-resumed');
    await taskLeft('it-not-resumed');
    await ensureWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      [record('orcl-a'), record('orcl-b')],
      ORACLE_EXECUTION_ROUTE.pathOf,
    );
    await updateRosterStep(MIGRATION_ID, WAVE_ID, 'orcl-a', 'it-resumed', {
      status: 'succeeded',
      attempts: 1,
    });
    await updateRosterStep(MIGRATION_ID, WAVE_ID, 'orcl-b', 'it-resumed', {
      status: 'running',
      attempts: 1,
    });

    await resumeExecutionAsyncTasks();

    await vi.waitFor(async () => expect(await statusOf()).toBe('completed'), {
      timeout: 10_000,
    });
    expect(resumed.mock.calls.map((c) => c[1].dbIdentifier)).toEqual([
      'orcl-b',
    ]);
    expect(notResumed).not.toHaveBeenCalled();
    expect(env.callbacks()).toMatchObject([
      { token: TOKEN, status: 'success' },
    ]);
  });

  it('keeps saying it runs a task, and stops it without recording or calling back once another engine has gone on with it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    let finish: (() => void) | undefined;
    let runnerSignal!: AbortSignal;
    const prefix = 'it-taken-over';
    const caller = taskFor(
      prefix,
      (_m, _r, { signal }) => {
        runnerSignal = signal;
        return new Promise((resolve) => (finish = () => resolve({})));
      },
      { route: routeThrough(prefix) },
    );
    const tasks = createTaskStateStore<IExecutionAsyncTaskState>(prefix);
    mockResolveExecutionRecords.mockResolvedValue([record('orcl-a')]);
    try {
      const token = await startTask(caller, MIGRATION_ID, {
        waveId: WAVE_ID,
        entityIds: ['orcl-a'],
      });
      const running = await vi.waitFor(async () => {
        expect(finish).toBeDefined();
        const state = await tasks.readTaskState(token);
        expect(state.status).toBe('running');
        return state;
      });

      await vi.advanceTimersToNextTimerAsync();
      await vi.waitFor(async () =>
        expect(
          Date.parse((await tasks.readTaskState(token)).heartbeatAt!),
        ).toBeGreaterThan(Date.parse(running.heartbeatAt!)),
      );

      const takenOver = {
        ...(await tasks.readTaskState(token)),
        ownerBootId: 'new-engine',
      };
      await tasks.writeTaskState(token, takenOver);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await vi.advanceTimersByTimeAsync(ABANDONED_AFTER_MS);

      await vi.waitFor(() =>
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(token)),
      );
      expect(runnerSignal.aborted).toBe(true);

      finish!();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
      expect(await tasks.readTaskState(token)).toEqual(takenOver);
      expect(env.callbacks()).toEqual([]);
    } finally {
      finish?.();
      vi.useRealTimers();
    }
  });

  // Running a finished task again would call back a step the workflow has
  // already left.
  it('leaves a finished task alone', async () => {
    await taskLeft('it-checked', { status: 'completed' });

    await resumeExecutionAsyncTasks();

    expect(runChecked).not.toHaveBeenCalled();
  });

  it('waits for a task another engine is still running, and runs it once that engine stops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      await taskLeft('it-checked', {
        ownerBootId: 'outgoing-engine',
        heartbeatAt: new Date().toISOString(),
      });

      await resumeExecutionAsyncTasks();
      expect(runChecked).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(ABANDONED_AFTER_MS);
      await vi.waitFor(() =>
        expect(runChecked).toHaveBeenCalledWith(TOKEN, expect.anything()),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the page of an Async Task', () => {
  it('is built from the task state, and still without one', async () => {
    const task = makeExecutionAsyncTask(
      'it-with-page',
      async () => ({}),
      async (state) =>
        `${state?.status ?? 'no state'}: ${Object.keys(state?.entities ?? {}).join(', ')}`,
      { route: routeThrough('it-with-page') },
    );
    const caller = taskCaller(task);

    expect((await caller.getGuidance({ token: randomUUID() })).markdown).toBe(
      'no state: ',
    );
    const { token } = await run(caller, [record('orcl-a')]);
    expect((await caller.getGuidance({ token })).markdown).toBe(
      'completed: orcl-a',
    );
  });
});
