/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { AUTO_PROCEED_DELAY_MS, makeUserTask } from './execution-user-tasks.js';
import {
  readWaveRoster,
  updateRosterStep,
} from '../execution-runtime/wave-roster-store.js';
import {
  rosterEntity,
  saveWaveRoster,
} from '../execution-runtime/wave-roster-store.test-support.js';
import { ORACLE_EXECUTION_ROUTE } from '../execution-runtime/oracle-execution-route.js';
import { ORACLE_DATA_PUMP_AND_DMS } from '../assessment-workflows/types.js';
import {
  assessedRecord,
  writeInventoryRevision,
} from './inventory-io.test-support.js';
import {
  startTask,
  taskCaller,
  useTaskTestEnv,
} from './task-state-store.test-support.js';

// Oracle's tasks, as oracle-execution-tasks.ts makes them.
const ORACLE = { route: ORACLE_EXECUTION_ROUTE };

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';

const env = useTaskTestEnv();

describe('makeUserTask proceeding', () => {
  const caller = taskCaller(
    makeUserTask('test-user-task', '# guidance', ORACLE),
  );

  it('takes one of two Proceeds sent at once and refuses the other, calling the workflow back once', async () => {
    const token = await startTask(caller, MIGRATION_ID, {
      entityIds: ['orcl-a'],
    });

    const outcomes = await Promise.allSettled([
      caller.proceed({ token }),
      caller.proceed({ token }),
    ]);

    expect(outcomes.map((o) => o.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(outcomes.find((o) => o.status === 'rejected')?.reason.message).toBe(
      'Task already completed',
    );
    expect(env.callbacks()).toHaveLength(1);
  });
});

describe('makeUserTask refreshByDatabase (UA3)', () => {
  const WAVE_ID = '11111111-1111-1111-1111-111111111111';
  const ua3 = makeUserTask('ua3-app-testing', '# guidance', {
    ...ORACLE,
    decisionField: 'testPassed',
    refreshByDatabase: true,
  });
  const ua3Caller = taskCaller(ua3);
  const WAVE = ['orcl-a', 'orcl-b'];

  /** Both Path A databases have been through every Async Task. */
  async function validated() {
    await saveWaveRoster(
      MIGRATION_ID,
      WAVE_ID,
      WAVE.map((id) =>
        rosterEntity(id, {
          path: 'A',
          succeeded: [
            'a1-data-pump-export',
            'a2-import-to-rds',
            'af3-data-validation',
          ],
        }),
      ),
    );
  }

  const start = () =>
    startTask(ua3Caller, MIGRATION_ID, { waveId: WAVE_ID, entityIds: WAVE });

  const steps = async (id: string) =>
    (await readWaveRoster(MIGRATION_ID, WAVE_ID))?.entities[id].steps;

  it('sends back only the database to export again, and tells the gateway to loop', async () => {
    await validated();
    const token = await start();

    const result = await ua3Caller.proceed({
      token,
      entities: {
        'orcl-a': { result: 'completed' },
        'orcl-b': { result: 'refresh' },
      },
    });

    expect(await steps('orcl-b')).toEqual({});
    expect((await steps('orcl-a'))?.['ua3-app-testing'].status).toBe(
      'succeeded',
    );
    expect(result.decision).toBe(false);
    expect(env.callbacks().at(-1)?.output).toMatchObject({
      testPassed: false,
      decision: false,
    });
  });

  it('does not ask an approved database again when the wave comes back', async () => {
    await validated();
    const first = await start();
    await ua3Caller.proceed({
      token: first,
      entities: {
        'orcl-a': { result: 'completed' },
        'orcl-b': { result: 'refresh' },
      },
    });
    // orcl-b goes round again.
    for (const step of [
      'a1-data-pump-export',
      'a2-import-to-rds',
      'af3-data-validation',
    ]) {
      await updateRosterStep(MIGRATION_ID, WAVE_ID, 'orcl-b', step, {
        status: 'succeeded',
        attempts: 1,
      });
    }

    const second = await start();
    const { entities } = await ua3Caller.getState({ token: second });

    expect(entities?.['orcl-a']).toMatchObject({
      applies: false,
      reason: 'not-due',
    });
    expect(entities?.['orcl-b'].applies).toBe(true);
  });

  it('lets the wave on when every database is approved', async () => {
    await validated();
    const token = await start();

    const result = await ua3Caller.proceed({
      token,
      entities: {
        'orcl-a': { result: 'completed' },
        'orcl-b': { result: 'completed' },
      },
    });

    expect(result.decision).toBe(true);
    expect((await steps('orcl-a'))?.['a1-data-pump-export'].status).toBe(
      'succeeded',
    );
  });

  it('applies a whole-wave decision to every database', async () => {
    await validated();
    const token = await start();

    await ua3Caller.proceed({ token, decision: false });

    expect(await steps('orcl-a')).toEqual({});
    expect(await steps('orcl-b')).toEqual({});
  });

  it('refuses a refresh on a task that does not offer it', async () => {
    const caller = taskCaller(
      makeUserTask('ua3-app-testing', '# guidance', ORACLE),
    );
    await validated();
    const token = await startTask(caller, MIGRATION_ID, {
      waveId: WAVE_ID,
      entityIds: WAVE,
    });

    await expect(
      caller.proceed({
        token,
        entities: {
          'orcl-a': { result: 'refresh' },
          'orcl-b': { result: 'completed' },
        },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('makeUserTask per database', () => {
  const WAVE_ID = '22222222-2222-2222-2222-222222222222';
  const ua1 = makeUserTask('ua1-dba-quiesce', '# guidance', ORACLE);
  const u2 = makeUserTask('u2-upload-dmp', '# guidance', ORACLE);
  const ub1 = makeUserTask('ub1-source-ddl', '# guidance', ORACLE);

  const WAVE = ['orcl-a1', 'orcl-a2', 'orcl-b1'];

  /** A mixed wave: two Path A databases and one Path B. */
  async function mixedWave() {
    await saveWaveRoster(MIGRATION_ID, WAVE_ID, [
      rosterEntity('orcl-a1', { path: 'A' }),
      rosterEntity('orcl-a2', { path: 'A' }),
      rosterEntity('orcl-b1', { path: 'B' }),
    ]);
  }

  async function startOn(task: typeof ua1) {
    const caller = taskCaller(task);
    const token = await startTask(caller, MIGRATION_ID, {
      waveId: WAVE_ID,
      entityIds: WAVE,
    });
    return { caller, token };
  }

  const exported = (
    id: string,
    status: 'succeeded' | 'failed',
    message?: string,
  ) =>
    updateRosterStep(MIGRATION_ID, WAVE_ID, id, 'a1-data-pump-export', {
      status,
      attempts: 1,
      ...(message ? { message } : {}),
    });

  it('shows every database of the wave, and which ones this task is for', async () => {
    await mixedWave();
    const { caller, token } = await startOn(ua1);

    const { entities } = await caller.getState({ token });

    expect(entities?.['orcl-a1']).toMatchObject({ path: 'A', applies: true });
    expect(entities?.['orcl-a2']).toMatchObject({ path: 'A', applies: true });
    expect(entities?.['orcl-b1']).toMatchObject({
      path: 'B',
      applies: false,
      reason: 'not-on-path',
    });
  });

  it('is for only the database whose Export failed when the wave comes back, with the error', async () => {
    await mixedWave();
    await exported('orcl-a1', 'succeeded');
    await exported('orcl-a2', 'failed', 'ORA-27072: disk full');
    const { caller, token } = await startOn(ua1);

    const { entities } = await caller.getState({ token });

    expect(entities?.['orcl-a1']).toMatchObject({
      applies: false,
      reason: 'not-due',
    });
    expect(entities?.['orcl-a2']).toMatchObject({
      applies: true,
      retrying: {
        step: 'a1-data-pump-export',
        message: 'ORA-27072: disk full',
      },
    });
  });

  it('says which databases already have data on the Target or CDC running', async () => {
    await mixedWave();
    for (const id of WAVE) await exported(id, 'succeeded');
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-a1',
      'a2-import-to-rds',
      {
        status: 'succeeded',
        attempts: 1,
      },
    );
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-b1',
      'a2-import-to-rds',
      {
        status: 'succeeded',
        attempts: 1,
      },
    );
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-b1',
      'ab3-start-dms-cdc',
      {
        status: 'succeeded',
        attempts: 1,
      },
    );
    const { caller, token } = await startOn(u2);

    const { entities } = await caller.getState({ token });

    expect(entities?.['orcl-a1']).toMatchObject({ targetLoaded: true });
    expect(entities?.['orcl-a1']).not.toHaveProperty('syncRunning');
    expect(entities?.['orcl-a2']).not.toHaveProperty('targetLoaded');
    expect(entities?.['orcl-b1']).toMatchObject({
      targetLoaded: true,
      syncRunning: true,
    });
  });

  it('refuses to proceed until every database it is for has a decision', async () => {
    await mixedWave();
    const { caller, token } = await startOn(ua1);

    await expect(
      caller.proceed({
        token,
        entities: { 'orcl-a1': { result: 'completed' } },
      }),
    ).rejects.toThrow(/orcl-a2 has no decision/);
  });

  it('refuses a decision for a database the task is not for', async () => {
    await mixedWave();
    const { caller, token } = await startOn(ua1);

    await expect(
      caller.proceed({
        token,
        entities: {
          'orcl-a1': { result: 'completed' },
          'orcl-a2': { result: 'completed' },
          'orcl-b1': { result: 'completed' },
        },
      }),
    ).rejects.toThrow(/not for orcl-b1/);
  });

  it('takes an excluded database off the wave, with who excluded it and why', async () => {
    await mixedWave();
    const { caller, token } = await startOn(ua1);

    const output = await caller.proceed({
      token,
      entities: {
        'orcl-a1': { result: 'completed' },
        'orcl-a2': {
          result: 'excluded',
          excludedReason: ' licence not renewed ',
        },
      },
    });

    expect(output.entities).toEqual({
      'orcl-a1': { result: 'completed' },
      'orcl-a2': { result: 'excluded' },
    });
    const roster = await readWaveRoster(MIGRATION_ID, WAVE_ID);
    expect(roster?.entities['orcl-a2']).toMatchObject({
      state: 'excluded',
      excludedBy: 'ua1-dba-quiesce',
      excludedReason: 'licence not renewed',
    });
    expect(roster?.entities['orcl-a1'].state).toBe('active');
    // The completed task keeps showing what was decided.
    const { entities, status } = await caller.getState({ token });
    expect(status).toBe('completed');
    expect(entities?.['orcl-a2'].result).toBe('excluded');
  });

  it('counts every database it is for as completed when no decisions are sent', async () => {
    await mixedWave();
    const { caller, token } = await startOn(ua1);

    const output = await caller.proceed({ token });

    expect(output.entities).toEqual({
      'orcl-a1': { result: 'completed' },
      'orcl-a2': { result: 'completed' },
    });
  });

  /** The body of the last callback the task sent to the Platform. */
  const lastCallback = () => env.callbacks().at(-1)!;

  it('moves on while a database is left on the wave', async () => {
    await mixedWave();
    const { caller, token } = await startOn(ua1);

    const result = await caller.proceed({
      token,
      entities: {
        'orcl-a1': { result: 'excluded', excludedReason: 'retired' },
        'orcl-a2': { result: 'excluded', excludedReason: 'retired' },
      },
    });

    expect(result.waveEnded).toBeUndefined();
    expect(lastCallback().status).toBe('success');
  });

  it("tells the Platform the wave's excluded databases and when each was excluded", async () => {
    await mixedWave();
    const { caller, token } = await startOn(ua1);

    await caller.proceed({
      token,
      entities: {
        'orcl-a1': { result: 'completed' },
        'orcl-a2': { result: 'excluded', excludedReason: 'retired' },
      },
    });

    const roster = await readWaveRoster(MIGRATION_ID, WAVE_ID);
    expect(lastCallback().output.excludedEntities).toEqual({
      'orcl-a2': roster?.entities['orcl-a2'].excludedAt,
    });
  });

  it('ends the wave as failed when it excludes the last database left', async () => {
    await mixedWave();
    const first = await startOn(ua1);
    await first.caller.proceed({
      token: first.token,
      entities: {
        'orcl-a1': { result: 'excluded', excludedReason: 'retired' },
        'orcl-a2': { result: 'excluded', excludedReason: 'retired' },
      },
    });
    const last = await startOn(ub1);

    const result = await last.caller.proceed({
      token: last.token,
      entities: {
        'orcl-b1': { result: 'excluded', excludedReason: 'retired' },
      },
    });

    expect(result.waveEnded).toBe(true);
    expect(lastCallback()).toMatchObject({
      token: last.token,
      status: 'failure',
      error: { code: 'WAVE_ALL_EXCLUDED' },
    });
    // Carried on the failure too, so the Platform marks them before the
    // wave fails.
    expect(Object.keys(lastCallback().output.excludedEntities).sort()).toEqual([
      'orcl-a1',
      'orcl-a2',
      'orcl-b1',
    ]);
    expect(
      (await readWaveRoster(MIGRATION_ID, WAVE_ID))?.entities['orcl-b1'].state,
    ).toBe('excluded');
  });
});

// Stage 4-6: the retry boundaries where going on is not the only way out.
describe('makeUserTask after a failed AB3 or AQ7', () => {
  const WAVE_ID = '33333333-3333-3333-3333-333333333333';
  const WAVE = ['orcl-b1', 'orcl-b2'];
  const ub1 = makeUserTask('ub1-source-ddl', '# guidance', {
    ...ORACLE,
    refreshAfterFailed: 'ab3-start-dms-cdc',
  });
  const uq7 = makeUserTask('uq7-cutover-approval', '# guidance', {
    ...ORACLE,
    waiveAfterFailed: 'aq7-readiness-eval',
  });

  /** Two Path B databases through `done`, and `failedStep` failed for b2. */
  async function upTo(done: string[], failedStep: string) {
    await saveWaveRoster(MIGRATION_ID, WAVE_ID, [
      rosterEntity('orcl-b1', { path: 'B', succeeded: [...done, failedStep] }),
      rosterEntity('orcl-b2', {
        path: 'B',
        succeeded: done,
        steps: {
          [failedStep]: { status: 'failed', attempts: 1, message: 'it failed' },
        },
      }),
    ]);
  }

  async function startOn(task: typeof ub1) {
    const caller = taskCaller(task);
    const token = await startTask(caller, MIGRATION_ID, {
      waveId: WAVE_ID,
      entityIds: WAVE,
    });
    return { caller, token };
  }

  const steps = async (id: string) =>
    (await readWaveRoster(MIGRATION_ID, WAVE_ID))?.entities[id].steps ?? {};

  it('lets UB1 retry AB3 alone or export again for a database AB3 failed for', async () => {
    await upTo(
      ['ub1-source-ddl', 'a1-data-pump-export', 'a2-import-to-rds'],
      'ab3-start-dms-cdc',
    );
    const { caller, token } = await startOn(ub1);

    const { entities } = await caller.getState({ token });
    expect(entities?.['orcl-b1'].applies).toBe(false);
    expect(entities?.['orcl-b2'].choices).toEqual([
      'retry',
      'refresh',
      'excluded',
    ]);

    await caller.proceed({
      token,
      entities: { 'orcl-b2': { result: 'refresh' } },
    });
    // Its results are gone, so A1 → U2 → A2 → AB3 run for it again.
    expect(await steps('orcl-b2')).toEqual({});
    expect((await steps('orcl-b1'))['a1-data-pump-export'].status).toBe(
      'succeeded',
    );
  });

  it('keeps the Export on a retry, so only AB3 runs again', async () => {
    await upTo(
      ['ub1-source-ddl', 'a1-data-pump-export', 'a2-import-to-rds'],
      'ab3-start-dms-cdc',
    );
    const { caller, token } = await startOn(ub1);

    await caller.proceed({
      token,
      entities: { 'orcl-b2': { result: 'retry' } },
    });

    const b2 = await steps('orcl-b2');
    expect(b2['a1-data-pump-export'].status).toBe('succeeded');
    expect(b2['ab3-start-dms-cdc'].status).toBe('failed');
  });

  it('lets UQ7 go on without a failed report, which lets AF1 run', async () => {
    await upTo(
      ['a1-data-pump-export', 'a2-import-to-rds', 'ab3-start-dms-cdc'],
      'aq7-readiness-eval',
    );
    const { caller, token } = await startOn(uq7);

    const { entities } = await caller.getState({ token });
    expect(entities?.['orcl-b1'].choices).toEqual(['completed', 'excluded']);
    expect(entities?.['orcl-b2'].choices).toEqual([
      'retry',
      'waive',
      'excluded',
    ]);

    await caller.proceed({
      token,
      entities: {
        'orcl-b1': { result: 'completed' },
        'orcl-b2': { result: 'waive' },
      },
    });

    expect((await steps('orcl-b2'))['aq7-readiness-eval']).toMatchObject({
      status: 'succeeded',
      waived: true,
    });
  });

  it('asks UQ7 again only for the database whose report was taken again', async () => {
    await upTo(
      ['a1-data-pump-export', 'a2-import-to-rds', 'ab3-start-dms-cdc'],
      'aq7-readiness-eval',
    );
    const first = await startOn(uq7);
    await first.caller.proceed({
      token: first.token,
      entities: {
        'orcl-b1': { result: 'completed' },
        'orcl-b2': { result: 'retry' },
      },
    });
    // R3 sends the wave back to AQ7, which succeeds for b2 this time.
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-b2',
      'aq7-readiness-eval',
      { status: 'succeeded', attempts: 2 },
    );

    const second = await startOn(uq7);
    const { entities } = await second.caller.getState({ token: second.token });

    expect(entities?.['orcl-b1']).toMatchObject({
      applies: false,
      reason: 'not-due',
    });
    expect(entities?.['orcl-b2'].applies).toBe(true);
  });

  it('refuses a choice the database is not offered', async () => {
    await upTo(
      ['a1-data-pump-export', 'a2-import-to-rds', 'ab3-start-dms-cdc'],
      'aq7-readiness-eval',
    );
    const { caller, token } = await startOn(uq7);

    await expect(
      caller.proceed({
        token,
        entities: {
          'orcl-b1': { result: 'waive' },
          'orcl-b2': { result: 'retry' },
        },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('makeUserTask with no database to decide', () => {
  const WAVE_ID = '44444444-4444-4444-4444-444444444444';
  const u2 = makeUserTask('u2-upload-dmp', '# guidance', ORACLE);
  const caller = taskCaller(u2);

  /** One Path B database back from a failed AB3: U2 is not for it. */
  async function cdcFailed() {
    await saveWaveRoster(MIGRATION_ID, WAVE_ID, [
      rosterEntity('orcl-b1', {
        path: 'B',
        succeeded: ['a1-data-pump-export', 'a2-import-to-rds'],
        steps: { 'ab3-start-dms-cdc': { status: 'failed', attempts: 1 } },
      }),
    ]);
  }

  async function startAndWait(
    token: string,
    {
      failure,
      entityIds = ['orcl-b1'],
    }: { failure?: string; entityIds?: string[] } = {},
  ) {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await startTask(caller, MIGRATION_ID, {
        token,
        waveId: WAVE_ID,
        entityIds,
        ...(failure ? { failure } : {}),
      });
      await vi.advanceTimersByTimeAsync(AUTO_PROCEED_DELAY_MS * 3);
    } finally {
      vi.useRealTimers();
    }
    // The completion runs on file I/O after the timer; let it finish.
    for (let i = 0; i < 50; i++) {
      if ((await caller.getState({ token })).status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it('completes itself shortly after it starts, and says so', async () => {
    await cdcFailed();
    const token = randomUUID();

    await startAndWait(token);

    // It calls the workflow back after it writes `completed`.
    await vi.waitFor(() =>
      expect(env.callbacks().at(-1)).toMatchObject({
        token,
        status: 'success',
      }),
    );
    expect(await caller.getState({ token })).toMatchObject({
      status: 'completed',
      autoProceeded: true,
    });
  });

  it('waits for the operator when a database needs it', async () => {
    await cdcFailed();
    await updateRosterStep(
      MIGRATION_ID,
      WAVE_ID,
      'orcl-b1',
      'a2-import-to-rds',
      { status: 'failed', attempts: 2 },
    );
    const token = randomUUID();

    await startAndWait(token);

    expect((await caller.getState({ token })).status).toBe('pending');
    expect(env.fetch).not.toHaveBeenCalled();
  });

  // Going on would fail the same way and come back here, again and again.
  it('waits for the operator after a failure no database was failed for', async () => {
    await cdcFailed();
    const token = randomUUID();

    await startAndWait(token, {
      failure: 'MAT could not read the wave roster.',
    });

    expect((await caller.getState({ token })).status).toBe('pending');
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it('waits for the operator when a database is not in the inventory, and says which', async () => {
    await cdcFailed();
    await writeInventoryRevision(MIGRATION_ID, [
      assessedRecord('orcl-b1', {
        recMigrationStrategy: ORACLE_DATA_PUMP_AND_DMS,
      }),
    ]);
    const token = randomUUID();

    await startAndWait(token, { entityIds: ['orcl-b1', 'orcl-gone'] });

    expect(await caller.getState({ token })).toMatchObject({
      status: 'pending',
      entityIdsNotInInventory: ['orcl-gone'],
    });
    expect((await caller.getGuidance({ token })).markdown).toMatch(
      /orcl\\?-gone/,
    );
    expect(env.fetch).not.toHaveBeenCalled();
  });
});
