/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IRosterEntity } from '../schema/wave-roster.js';
import {
  ORACLE_EXECUTION_ROUTE,
  countEligible,
  type OraclePath,
} from './oracle-execution-route.js';
import {
  selectForStep,
  summarizeStep,
  userStepApplies,
} from './execution-route.js';
import { rosterEntity } from './wave-roster-store.test-support.js';

const ORACLE = { route: ORACLE_EXECUTION_ROUTE };

function entity(
  path: OraclePath,
  succeeded: string[],
  overrides: Partial<IRosterEntity> = {},
): IRosterEntity {
  return rosterEntity('orcl-a', { path, succeeded, ...overrides });
}

describe('selectForStep', () => {
  it('lets Path A go from A2 straight to AF3', () => {
    expect(
      selectForStep(
        entity('A', ['a1-data-pump-export', 'a2-import-to-rds']),
        'af3-data-validation',
        ORACLE,
      ),
    ).toEqual({ action: 'run' });
  });

  it('holds Path B at AF3 until AF1 has succeeded', () => {
    const b = entity('B', [
      'a1-data-pump-export',
      'a2-import-to-rds',
      'ab3-start-dms-cdc',
      'aq7-readiness-eval',
    ]);
    expect(selectForStep(b, 'af3-data-validation', ORACLE)).toEqual({
      action: 'blocked',
      blockedBy: 'af1-final-cdc-wait',
    });
  });

  it('skips a Path B task for a Path A database', () => {
    expect(selectForStep(entity('A', []), 'ab3-start-dms-cdc', ORACLE)).toEqual(
      {
        action: 'not-on-path',
      },
    );
  });

  it('reports an excluded database before anything else', () => {
    expect(
      selectForStep(
        entity('A', [], { state: 'excluded' }),
        'a1-data-pump-export',
        ORACLE,
      ),
    ).toEqual({ action: 'excluded' });
  });

  it('reports a task already succeeded as done', () => {
    expect(
      selectForStep(
        entity('A', ['a1-data-pump-export']),
        'a1-data-pump-export',
        ORACLE,
      ),
    ).toEqual({ action: 'done' });
  });

  it('refuses an unknown task', () => {
    expect(() =>
      selectForStep(entity('A', []), 'u2-upload-dmp', ORACLE),
    ).toThrow(/Unknown execution task/);
  });
});

describe('summarizeStep', () => {
  it('counts a database that never ran as failed, not as done', () => {
    const roster = {
      migrationId: 'm',
      waveId: 'w',
      createdAt: '',
      entities: {
        'orcl-a': entity('A', ['a1-data-pump-export']),
        'orcl-b': { ...entity('A', []), dbIdentifier: 'orcl-b' },
      },
    };
    expect(
      summarizeStep(
        roster,
        ['orcl-a', 'orcl-b'],
        'a1-data-pump-export',
        ORACLE,
      ),
    ).toEqual({
      total: 2,
      succeeded: 1,
      failed: 1,
      skipped: 0,
      excluded: 0,
    });
  });
});

describe('userStepApplies', () => {
  const A_DONE = ['a1-data-pump-export', 'a2-import-to-rds'];
  const B_TO_CDC = [...A_DONE];

  it('puts UB1 in front of a Path B Export, and of CDC when AB3 failed', () => {
    expect(
      userStepApplies(
        entity('B', []),
        'ub1-source-ddl',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({
      applies: true,
    });
    const cdcFailed = entity('B', B_TO_CDC);
    cdcFailed.steps['ab3-start-dms-cdc'] = {
      status: 'failed',
      attempts: 1,
      message: 'task failed',
    };
    expect(
      userStepApplies(cdcFailed, 'ub1-source-ddl', ORACLE_EXECUTION_ROUTE),
    ).toEqual({
      applies: true,
      retrying: { step: 'ab3-start-dms-cdc', message: 'task failed' },
    });
  });

  // UB2 pauses the Target's triggers and jobs, which every Import creates
  // enabled: it is asked whenever CDC is next, so again after a refresh, and
  // again on the way back from a failed AB3, but never on Path A.
  it('puts UB2 in front of CDC on Path B, again after a refresh or a failed AB3', () => {
    const imported = entity('B', B_TO_CDC);
    expect(
      userStepApplies(
        imported,
        'ub2-pause-target-triggers',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({
      applies: true,
    });
    expect(
      userStepApplies(
        entity('B', ['a1-data-pump-export']),
        'ub2-pause-target-triggers',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({ applies: false, reason: 'not-due' });
    expect(
      userStepApplies(
        entity('A', A_DONE),
        'ub2-pause-target-triggers',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({ applies: false, reason: 'not-on-path' });

    const paused = entity('B', [...B_TO_CDC, 'ub2-pause-target-triggers']);
    expect(
      userStepApplies(
        paused,
        'ub2-pause-target-triggers',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({
      applies: false,
      reason: 'not-due',
    });
    paused.steps['ab3-start-dms-cdc'] = {
      status: 'failed',
      attempts: 1,
      message: 'task failed',
    };
    expect(
      userStepApplies(
        paused,
        'ub2-pause-target-triggers',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({
      applies: true,
      retrying: { step: 'ab3-start-dms-cdc', message: 'task failed' },
    });
  });

  it('keeps UQ7 and UQ7Q for Path B databases not through AF1 yet', () => {
    const ready = entity('B', [
      ...B_TO_CDC,
      'ab3-start-dms-cdc',
      'aq7-readiness-eval',
    ]);
    expect(
      userStepApplies(ready, 'uq7-cutover-approval', ORACLE_EXECUTION_ROUTE)
        .applies,
    ).toBe(true);
    expect(
      userStepApplies(ready, 'uq7q-quiesce-source', ORACLE_EXECUTION_ROUTE)
        .applies,
    ).toBe(true);
    expect(
      userStepApplies(
        entity('A', A_DONE),
        'uq7-cutover-approval',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({
      applies: false,
      reason: 'not-on-path',
    });
  });

  it('holds UA3, F2 and UF4 until every Async Task on the Path has succeeded', () => {
    const validated = entity('A', [...A_DONE, 'af3-data-validation']);
    for (const prefix of [
      'ua3-app-testing',
      'f2-bring-online',
      'uf4-release',
    ]) {
      expect(
        userStepApplies(validated, prefix, ORACLE_EXECUTION_ROUTE).applies,
      ).toBe(true);
      expect(
        userStepApplies(entity('A', A_DONE), prefix, ORACLE_EXECUTION_ROUTE),
      ).toEqual({
        applies: false,
        reason: 'not-due',
      });
    }
  });

  it('reports the Import flag of a failed Import on U2', () => {
    const importFailed = entity('A', ['a1-data-pump-export']);
    importFailed.steps['a2-import-to-rds'] = {
      status: 'failed',
      attempts: 1,
      importStarted: true,
    };
    expect(
      userStepApplies(importFailed, 'u2-upload-dmp', ORACLE_EXECUTION_ROUTE),
    ).toEqual({
      applies: true,
      retrying: { step: 'a2-import-to-rds', importStarted: true },
    });
  });

  it('does not ask a database it already let through again, unless the task after it failed', () => {
    const approved = entity('B', [
      ...B_TO_CDC,
      'ab3-start-dms-cdc',
      'aq7-readiness-eval',
      'uq7-cutover-approval',
    ]);
    expect(
      userStepApplies(approved, 'uq7-cutover-approval', ORACLE_EXECUTION_ROUTE),
    ).toEqual({
      applies: false,
      reason: 'not-due',
    });
    approved.steps['aq7-readiness-eval'] = { status: 'failed', attempts: 2 };
    expect(
      userStepApplies(approved, 'uq7-cutover-approval', ORACLE_EXECUTION_ROUTE)
        .applies,
    ).toBe(true);
  });

  it('is for every active database for a task it does not know', () => {
    expect(
      userStepApplies(
        entity('B', []),
        'some-other-task',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({
      applies: true,
    });
    expect(
      userStepApplies(
        entity('B', [], { state: 'excluded' }),
        'some-other-task',
        ORACLE_EXECUTION_ROUTE,
      ),
    ).toEqual({ applies: false, reason: 'excluded' });
  });
});

describe('countEligible', () => {
  const failed = { status: 'failed', attempts: 1 } as const;

  it('offers UB1 again to a database AB3 failed for, and UA1 to none past its Export', () => {
    const cdcFailed = entity('B', ['a1-data-pump-export', 'a2-import-to-rds'], {
      dbIdentifier: 'orcl-b',
    });
    cdcFailed.steps['ab3-start-dms-cdc'] = failed;
    const imported = entity('A', ['a1-data-pump-export', 'a2-import-to-rds']);

    expect(
      countEligible(
        { entities: { 'orcl-a': imported, 'orcl-b': cdcFailed } } as never,
        ['orcl-a', 'orcl-b'],
      ),
    ).toMatchObject({ UB1: 1, UA1: 0, AB3: 1, A1: 0, AQ7: 0 });
  });

  it('counts for R3 the databases whose readiness report is still to take', () => {
    const reportFailed = entity('B', [
      'a1-data-pump-export',
      'a2-import-to-rds',
      'ab3-start-dms-cdc',
    ]);
    reportFailed.steps['aq7-readiness-eval'] = failed;
    const waived = entity(
      'B',
      ['a1-data-pump-export', 'a2-import-to-rds', 'ab3-start-dms-cdc'],
      { dbIdentifier: 'orcl-w' },
    );
    waived.steps['aq7-readiness-eval'] = {
      status: 'succeeded',
      attempts: 1,
      waived: true,
    };

    expect(
      countEligible(
        { entities: { 'orcl-a': reportFailed, 'orcl-w': waived } } as never,
        ['orcl-a', 'orcl-w'],
      ).AQ7,
    ).toBe(1);
    // A waived report lets AF1 run.
    expect(selectForStep(waived, 'af1-final-cdc-wait', ORACLE)).toEqual({
      action: 'run',
    });
  });
});
