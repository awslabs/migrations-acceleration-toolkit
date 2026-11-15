/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildProceedEntities,
  decisionProblems,
  hasProblems,
  initialDecisions,
  needsCutoverConfirmation,
  leavesWaveEmpty,
  taskNameOfPrefix,
  type WaveDatabaseRow,
} from './wave-database-decisions';

function row(overrides: Partial<WaveDatabaseRow> = {}): WaveDatabaseRow {
  return {
    dbIdentifier: 'orcl',
    engine: 'oracle',
    path: 'A',
    mode: 'hybrid',
    state: 'active',
    applies: true,
    ...overrides,
  };
}

describe('initialDecisions', () => {
  it('starts a database back from a failure on Retry, the rest on Continue, and leaves out the rest of the wave', () => {
    const decisions = initialDecisions({
      a: row(),
      b: row({ retrying: { step: 'a1-data-pump-export' } }),
      c: row({ applies: false, reason: 'not-on-path' }),
    });
    expect(decisions).toEqual({
      a: { result: 'completed' },
      b: { result: 'retry' },
    });
  });

  it('leaves a database whose comparison did not pass undecided', () => {
    // Continue there switches the application to a Target that did not
    // match, so it has to be chosen, not left in place (06 §6.16).
    const validation = (overallPassed: boolean) => ({
      overallPassed,
      rowCountResults: [],
      checksumResults: [],
      sequenceAdjustments: [],
      pkIntegrityResults: [],
    });
    const rows = {
      passed: row({ validation: validation(true) }),
      failed: row({ validation: validation(false) }),
    };

    const decisions = initialDecisions(rows);

    expect(decisions).toEqual({ passed: { result: 'completed' } });
    expect(decisionProblems(rows, decisions).undecided).toEqual(['failed']);
    expect(needsCutoverConfirmation(rows.failed, 'completed')).toBe(true);
    expect(needsCutoverConfirmation(rows.failed, 'refresh')).toBe(false);
    expect(needsCutoverConfirmation(rows.passed, 'completed')).toBe(false);
  });
});

describe('decisionProblems', () => {
  it('needs a decision for every database the task is for', () => {
    const problems = decisionProblems(
      { a: row(), b: row() },
      {
        a: { result: 'completed' },
      },
    );
    expect(problems.undecided).toEqual(['b']);
    expect(hasProblems(problems)).toBe(true);
  });

  it('needs a reason to exclude', () => {
    const problems = decisionProblems(
      { a: row() },
      {
        a: { result: 'excluded', excludedReason: '  ' },
      },
    );
    expect(problems.missingReason).toEqual(['a']);
  });

  it('is clean when every database is decided', () => {
    expect(
      hasProblems(
        decisionProblems({ a: row() }, { a: { result: 'completed' } }),
      ),
    ).toBe(false);
  });
});

describe('buildProceedEntities', () => {
  it("sends each database's decision, and nothing for one the task is not for", () => {
    const rows = {
      a: row({ retrying: { step: 'a1-data-pump-export' } }),
      b: row({ path: 'B' }),
      c: row({ applies: false, reason: 'not-on-path' }),
    };
    expect(
      buildProceedEntities(rows, {
        a: { result: 'retry' },
        b: { result: 'excluded', excludedReason: ' licence ' },
      }),
    ).toEqual({
      a: { result: 'retry' },
      b: { result: 'excluded', excludedReason: 'licence' },
    });
  });
});

describe('taskNameOfPrefix', () => {
  it('maps an engine task prefix to the name its labels are keyed by', () => {
    expect(taskNameOfPrefix('a1-data-pump-export')).toBe('a1DataPumpExport');
    expect(taskNameOfPrefix('uq7q-quiesce-source')).toBe('uq7qQuiesceSource');
    expect(taskNameOfPrefix('ab3-start-dms-cdc')).toBe('ab3StartDmsCdc');
    expect(taskNameOfPrefix('sql-server-retry-step')).toBe(
      'sqlServerRetryStep',
    );
  });
});

describe('leavesWaveEmpty', () => {
  const rows = {
    a: row(),
    b: row({ state: 'excluded', applies: false, reason: 'excluded' }),
    c: row({ path: 'B', applies: false, reason: 'not-on-path' }),
  };

  it('is false while a database the task is not for is still on the wave', () => {
    expect(leavesWaveEmpty(rows, { a: { result: 'excluded' } })).toBe(false);
  });

  it('is true when the decisions exclude every database still on the wave', () => {
    const { a, b } = rows;
    expect(leavesWaveEmpty({ a, b }, { a: { result: 'excluded' } })).toBe(true);
  });

  it('is false when one of them is kept', () => {
    const { a, b } = rows;
    expect(leavesWaveEmpty({ a, b }, { a: { result: 'retry' } })).toBe(false);
    expect(leavesWaveEmpty({ a, b }, {})).toBe(false);
  });
});
