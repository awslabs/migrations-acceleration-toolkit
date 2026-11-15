/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compileMetric } from './metric-sql.js';
import { executionScopeClause } from './dimension-sql.js';
import { resolveTimeRange } from './time-range.js';
import { type TestStore, createTestStore } from './test-support.js';
import type { Metric, Widget } from '../../schema/metrics.js';

/**
 * The read scope of R10 (§7.2) for registry rows, which are keyed by execution
 * rather than by migration.
 *
 * These assert on the **generated SQL** as well as on the results, deliberately: a
 * post-hoc row filter cannot un-sum an aggregate that already counted rows the
 * caller may not see, so the predicate has to be *in* the query — and a future
 * refactor that quietly drops it has to fail a test rather than silently widen a
 * total.
 */

const MINE = 'exec-mine';
const THEIRS = 'exec-theirs';

let harness: TestStore & { close: () => void };

beforeEach(() => {
  harness = createTestStore();
  // Two executions' worth of resources, so a leak is visible as a count.
  harness.store.processInventory({
    context: {
      source: 'engine',
      engine_name: 'engine-database',
      execution_id: MINE,
      occurred_at: '2026-06-01T00:00:00.000Z',
    },
    inventory: [
      {
        resource_id: 'db-1',
        resource_type: 'database',
        name: 'db-1',
        status: 'discovered',
      },
      {
        resource_id: 'db-2',
        resource_type: 'database',
        name: 'db-2',
        status: 'assessed',
      },
    ],
  });
  harness.store.processInventory({
    context: {
      source: 'engine',
      engine_name: 'engine-database',
      execution_id: THEIRS,
      occurred_at: '2026-06-01T00:00:00.000Z',
    },
    inventory: [
      {
        resource_id: 'db-9',
        resource_type: 'database',
        name: 'db-9',
        status: 'discovered',
      },
    ],
  });
});

afterEach(() => {
  harness.close();
});

const COUNT: Metric = ['Resources/Platform', 'Resource', 'Count', {}];
const widget = (overrides: Partial<Widget> = {}): Widget =>
  ({
    title: 'Resources',
    view: 'bar',
    scope: 'global',
    metrics: [COUNT],
    ...overrides,
  }) as Widget;

describe('executionScopeClause', () => {
  it('adds nothing when the caller is unrestricted', () => {
    expect(executionScopeClause('execution_id', undefined)).toBeUndefined();
  });

  it('is 1 = 0 when the caller may see nothing', () => {
    // The distinction that matters: "nothing visible" must not compile to "no
    // filter", which would show every row instead of none. `IN ()` is not valid
    // SQL either, so this is the only correct rendering.
    expect(executionScopeClause('execution_id', [])).toStrictEqual({
      clause: '1 = 0',
      params: [],
    });
  });

  it('binds one placeholder per id, and never interpolates them', () => {
    const scope = executionScopeClause('execution_id', [MINE, THEIRS]);

    expect(scope?.clause).toBe('"execution_id" IN (?, ?)');
    expect(scope?.params).toStrictEqual([MINE, THEIRS]);
    // Ids come from stored data, but they are still bound rather than pasted.
    expect(scope?.clause).not.toContain(MINE);
  });

  it('qualifies the column when the query joins', () => {
    expect(executionScopeClause('execution_id', [MINE], 'e.')?.clause).toBe(
      'e."execution_id" IN (?)',
    );
  });
});

describe('compileMetric — current state', () => {
  it('leaves the SQL alone for an unrestricted caller', () => {
    const compiled = compileMetric(COUNT, 'global', undefined, false);

    expect(compiled.sql).not.toContain('IN (');
    expect(compiled.sql).not.toContain('1 = 0');
  });

  it('pushes the scope into the WHERE clause', () => {
    const compiled = compileMetric(COUNT, 'global', undefined, false, [MINE]);

    expect(compiled.sql).toContain('"execution_id" IN (?)');
    expect(compiled.params).toContain(MINE);
  });

  it('compiles "nothing visible" to a query that returns nothing', () => {
    const compiled = compileMetric(COUNT, 'global', undefined, false, []);

    expect(compiled.sql).toContain('1 = 0');
  });
});

describe('compileMetric — time series', () => {
  const range = resolveTimeRange(
    { from: '2026-05-01T00:00:00.000Z', to: '2026-07-01T00:00:00.000Z' },
    new Date('2026-07-01T00:00:00.000Z'),
  );
  const occupancy: Metric = [
    'Resources/Platform',
    'Resource',
    'Count',
    { GroupBy: 'status', Mode: 'occupancy' },
  ];
  const transitions: Metric = [
    'Resources/Platform',
    'Resource',
    'Count',
    { GroupBy: 'status', Mode: 'transitions' },
  ];

  it('scopes the occupancy CTE, which every aggregate reads from', () => {
    const compiled = compileMetric(occupancy, 'global', range, true, [MINE]);

    expect(compiled.sql).toContain('e."execution_id" IN (?)');
    expect(compiled.params).toContain(MINE);
  });

  it('scopes the transitions query, which has no CTE', () => {
    const compiled = compileMetric(transitions, 'global', range, true, [MINE]);

    expect(compiled.sql).toContain('"execution_id" IN (?)');
    expect(compiled.params).toContain(MINE);
  });

  it('compiles "nothing visible" to nothing in both shapes', () => {
    expect(compileMetric(occupancy, 'global', range, true, []).sql).toContain(
      '1 = 0',
    );
    expect(compileMetric(transitions, 'global', range, true, []).sql).toContain(
      '1 = 0',
    );
  });
});

describe('listResources', () => {
  it('returns every row for an unrestricted caller', () => {
    expect(
      harness.store
        .listResources()
        .map((r) => r.resource_id)
        .sort(),
    ).toStrictEqual(['db-1', 'db-2', 'db-9']);
  });

  it('returns only the caller’s executions', () => {
    const rows = harness.store.listResources({ visibleExecutionIds: [MINE] });

    expect(rows.map((r) => r.resource_id).sort()).toStrictEqual([
      'db-1',
      'db-2',
    ]);
  });

  it('returns nothing when the caller sees nothing', () => {
    expect(
      harness.store.listResources({ visibleExecutionIds: [] }),
    ).toStrictEqual([]);
  });

  it('combines with the caller’s own executionId filter', () => {
    // Asking for someone else's execution while scoped to your own returns
    // nothing, rather than the filter overriding the scope.
    expect(
      harness.store.listResources({
        executionId: THEIRS,
        visibleExecutionIds: [MINE],
      }),
    ).toStrictEqual([]);
  });
});

describe('getMetricData', () => {
  it('counts every resource for an unrestricted caller', () => {
    const [series] = harness.store.getMetricData(widget());

    expect(series.data[0].value).toBe(3);
  });

  it('counts only the caller’s resources — the aggregate itself is scoped', () => {
    const [series] = harness.store.getMetricData(widget(), [MINE]);

    expect(series.data[0].value).toBe(2);
  });

  it('counts zero when the caller sees nothing', () => {
    const series = harness.store.getMetricData(widget(), []);

    // An ungrouped COUNT over no rows is one row of zero, not an empty result —
    // the chart shows "0" rather than "no data", which is the honest answer.
    expect(
      series.flatMap((line) => line.data.map((d) => d.value)),
    ).toStrictEqual([0]);
  });

  it('scopes a grouped breakdown too', () => {
    const grouped = widget({
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'execution_id' },
        ],
      ] as Widget['metrics'],
    });

    const scoped = harness.store.getMetricData(grouped, [MINE]);
    const keys = scoped.flatMap((line) => line.data.map((d) => d.keys[0]));

    expect(keys).toStrictEqual([MINE]);
  });
});

describe('listDimensionValues', () => {
  it('enumerates values across every execution when unrestricted', () => {
    expect(
      harness.store.listDimensionValues('execution_id').values.sort(),
    ).toStrictEqual([MINE, THEIRS]);
  });

  it('does not enumerate values that exist only in invisible executions', () => {
    // Otherwise a filter dropdown leaks the existence of another user's data.
    expect(
      harness.store.listDimensionValues('execution_id', 100, [MINE]).values,
    ).toStrictEqual([MINE]);
  });

  it('enumerates nothing when the caller sees nothing', () => {
    expect(
      harness.store.listDimensionValues('status', 100, []).values,
    ).toStrictEqual([]);
  });
});
