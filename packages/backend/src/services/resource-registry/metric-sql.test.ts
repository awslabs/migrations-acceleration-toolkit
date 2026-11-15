/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { MetricSchema, type Metric } from '../../schema/metrics.js';
import { compileMetric, dimensionKeysByOwnership } from './metric-sql.js';

/** Normalise whitespace so assertions don't depend on formatting. */
function flat(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

// Regression guard: a single modifier object carrying multiple keys must keep
// all of them through Zod parsing. A union-of-single-key-objects schema silently
// stripped the non-matching keys, which dropped `Mode` and made an occupancy
// time-series compile as transitions.
describe('Zod-parsed modifiers preserve all keys', () => {
  it.each([
    [
      'Resources/Platform',
      'Resource',
      'Count',
      { GroupBy: 'status', Mode: 'occupancy' },
    ],
    [
      'Resources/Engine',
      'storageGb',
      'Sum',
      { Filter: { 'Resources/User:priority': 'high' }, GroupBy: 'region' },
    ],
  ] as const)(
    'keeps every key on a single %s modifier object',
    (namespace, measure, statistic, modifier) => {
      const parsed = MetricSchema.parse([
        namespace,
        measure,
        statistic,
        modifier,
      ]);
      expect(parsed[3]).toEqual(modifier);
    },
  );

  it('compiles a parsed occupancy metric as occupancy, not transitions', () => {
    const parsed = MetricSchema.parse([
      'Resources/Platform',
      'Resource',
      'Count',
      { GroupBy: 'status', Mode: 'occupancy' },
    ]) as Metric;
    const { sql } = compileMetric(parsed, 'global', {
      from: '2026-06-01',
      to: '2026-06-02',
      bucket: 'day',
    });
    // Occupancy uses the recursive bucket CTE + ROW_NUMBER dedup; transitions
    // would be a flat GROUP BY over date(occurred_at) with no window function.
    expect(sql).toContain('ROW_NUMBER()');
    expect(sql).toContain('WITH RECURSIVE buckets');
  });
});

describe('dimensionKeysByOwnership', () => {
  it('groups bare and prefixed keys by resolved ownership', () => {
    const metric: Metric = [
      'Resources/User',
      'cost',
      'Sum',
      { GroupBy: 'team', Filter: { 'Resources/Platform:status': 'completed' } },
    ];
    // `cost` and `team` are bare → User (head); status is prefixed → Platform.
    expect(dimensionKeysByOwnership(metric)).toEqual({
      User: ['cost', 'team'],
      Platform: ['status'],
    });
  });

  it('omits ownerships that are not referenced', () => {
    const metric: Metric = [
      'Resources/Platform',
      'Resource',
      'Count',
      { GroupBy: 'status' },
    ];
    expect(dimensionKeysByOwnership(metric).User).toBeUndefined();
  });
});

// Grouping, scoping, keyless scalars and json_extract dimension reads are all
// asserted by result in get-metric-data.test.ts, which is strictly stronger than
// matching the compiled SQL. What lives here is only what a result cannot show.
describe('compileMetric — filter value binding', () => {
  // The schema allows boolean filter values, but better-sqlite3 cannot bind a JS
  // boolean and json_extract yields 1/0 for JSON booleans — so booleans must be
  // coerced to 1/0 at compile time or the query throws at bind time.
  it('coerces a boolean filter value to 1/0 so it binds and matches', () => {
    const metric: Metric = [
      'Resources/Platform',
      'Resource',
      'Count',
      { Filter: { 'Resources/Engine:healthy': true } },
    ];
    const { params } = compileMetric(metric, 'global');
    expect(params).toEqual(['$."healthy"', 1]);
  });
});

// Both remaining tests exist for their explicit `params` ordering assertion: a
// measure path and a key path are both bound `?`s in the SELECT, so a swap yields
// wrong numbers rather than an error.
describe('compileMetric — engine/user dimensions via json_extract', () => {
  it('aggregates a numeric engine measure grouped by another engine dimension', () => {
    const metric: Metric = [
      'Resources/Engine',
      'storageAllocatedGb',
      'Sum',
      { GroupBy: 'region' },
    ];
    const { sql, params } = compileMetric(metric, 'mig-1');
    expect(flat(sql)).toBe(
      'SELECT json_extract("engine_tags", ?) AS g0, SUM(json_extract("engine_tags", ?)) AS value FROM "resources" WHERE "deleted_at" IS NULL AND "execution_id" = ? GROUP BY g0',
    );
    // key path, then measure path, then scope — textual order.
    expect(params).toEqual(['$."region"', '$."storageAllocatedGb"', 'mig-1']);
  });

  it('supports a cross-namespace User filter on an Engine metric', () => {
    const metric: Metric = [
      'Resources/Engine',
      'storageAllocatedGb',
      'Sum',
      { Filter: { 'Resources/User:priority': 'high' }, GroupBy: 'region' },
    ];
    const { sql, params } = compileMetric(metric, 'global');
    // measure path (select), key path (select), then filter path + value (where)
    expect(flat(sql)).toContain('json_extract("user_tags", ?) = ?');
    expect(params).toEqual([
      '$."region"', // GroupBy key (selected first)
      '$."storageAllocatedGb"', // measure
      '$."priority"', // User filter path
      'high', // filter value
    ]);
  });
});

describe('compileMetric — statistics', () => {
  it.each(['Sum', 'Average', 'Min', 'Max'] as const)(
    'maps %s to the right SQL aggregate',
    (stat) => {
      const fn = { Sum: 'SUM', Average: 'AVG', Min: 'MIN', Max: 'MAX' }[stat];
      const metric: Metric = ['Resources/Engine', 'storageAllocatedGb', stat];
      const { sql } = compileMetric(metric, 'global');
      expect(flat(sql)).toContain(`${fn}(json_extract("engine_tags", ?))`);
    },
  );
});

describe('compileMetric — validation', () => {
  it('rejects an unknown Platform dimension (allowlist guards SQL injection)', () => {
    const metric: Metric = [
      'Resources/Platform',
      'Resource',
      'Count',
      { GroupBy: 'status; DROP TABLE resources;--' },
    ];
    expect(() => compileMetric(metric, 'global')).toThrow(
      /Unknown Platform dimension/,
    );
  });

  it('rejects Count with a non-Resource measure', () => {
    const metric: Metric = ['Resources/Engine', 'storageAllocatedGb', 'Count'];
    expect(() => compileMetric(metric, 'global')).toThrow(
      /Count is only valid/,
    );
  });

  it('rejects an aggregate over the Resource sentinel', () => {
    const metric: Metric = ['Resources/Platform', 'Resource', 'Sum'];
    expect(() => compileMetric(metric, 'global')).toThrow(
      /requires a numeric measure/,
    );
  });

  it('binds a malicious filter value as a parameter, never interpolated', () => {
    const evil = "'; DROP TABLE resources;--";
    const metric: Metric = [
      'Resources/Platform',
      'Resource',
      'Count',
      { Filter: { status: evil } },
    ];
    const { sql, params } = compileMetric(metric, 'global');
    expect(sql).not.toContain('DROP TABLE');
    expect(params).toContain(evil);
  });
});
