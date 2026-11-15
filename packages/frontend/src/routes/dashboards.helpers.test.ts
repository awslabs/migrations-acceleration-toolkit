/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  MIGRATION_SCOPE,
  dashboardPickerStatus,
  applyToMigration,
  bucketAxis,
  dateRangeToTimeRange,
  isValidRange,
  requireRange,
  resolveMigrationScope,
  scopeWidget,
  scopedWidgets,
  widgetSpan,
  type Dashboard,
} from './dashboards.helpers';

const dashboard: Dashboard = {
  name: 'd',
  scope: 'mig-42',
  widgets: [
    { view: 'bar', metrics: [['Resources/Platform', 'Resource', 'Count']] },
    {
      view: 'pie',
      metrics: [['Resources/Platform', 'Resource', 'Count']],
      width: 4,
      height: 6,
    },
  ],
};

describe('scopeWidget', () => {
  it("applies the dashboard's scope to the widget", () => {
    const scoped = scopeWidget(dashboard, dashboard.widgets[0]);
    expect(scoped.scope).toBe('mig-42');
    expect(scoped.view).toBe('bar');
  });

  it('defaults scope to global when the dashboard has none', () => {
    const scoped = scopeWidget({ scope: undefined }, dashboard.widgets[0]);
    expect(scoped.scope).toBe('global');
  });

  it("lets the widget's own scope override the dashboard scope", () => {
    const scoped = scopeWidget(dashboard, {
      ...dashboard.widgets[0],
      ...({ scope: 'mig-99' } as object),
    });
    expect(scoped.scope).toBe('mig-99');
  });
});

describe('scopedWidgets', () => {
  it('maps every widget with the dashboard scope, preserving order', () => {
    const scoped = scopedWidgets(dashboard);
    expect(scoped).toHaveLength(2);
    expect(scoped.map((w) => w.scope)).toEqual(['mig-42', 'mig-42']);
    expect(scoped.map((w) => w.view)).toEqual(['bar', 'pie']);
  });
});

describe('resolveMigrationScope', () => {
  const shipped: Dashboard = {
    name: 'engine-authored',
    scope: MIGRATION_SCOPE,
    widgets: [
      { view: 'bar', metrics: [['Resources/Platform', 'Resource', 'Count']] },
      {
        view: 'pie',
        scope: MIGRATION_SCOPE,
        metrics: [['Resources/Platform', 'Resource', 'Count']],
      },
    ],
  };

  it('substitutes the migration id for the marker at both levels', () => {
    const resolved = resolveMigrationScope(shipped, 'mig-7');
    expect(resolved.scope).toBe('mig-7');
    expect(scopedWidgets(resolved).map((w) => w.scope)).toEqual([
      'mig-7',
      'mig-7',
    ]);
  });

  it('leaves an explicit widget scope that is not the marker alone', () => {
    const resolved = resolveMigrationScope(
      { ...shipped, widgets: [{ ...shipped.widgets[1], scope: 'global' }] },
      'mig-7',
    );
    expect(scopedWidgets(resolved).map((w) => w.scope)).toEqual(['global']);
  });

  it('scopes a dashboard that declares no scope at all', () => {
    const resolved = resolveMigrationScope(
      { ...shipped, scope: undefined as unknown as string },
      'mig-7',
    );
    expect(resolved.scope).toBe('mig-7');
  });
});

describe('applyToMigration', () => {
  const saved: Dashboard = {
    name: 'Cutover risk',
    scope: 'global',
    widgets: [
      { view: 'bar', metrics: [['Resources/Platform', 'Resource', 'Count']] },
      {
        view: 'pie',
        scope: 'global',
        metrics: [['Resources/Platform', 'Resource', 'Count']],
      },
    ],
  };

  it('overrides a global scope, unlike resolveMigrationScope', () => {
    expect(resolveMigrationScope(saved, 'mig-7').scope).toBe('global');
    expect(applyToMigration(saved, 'mig-7').scope).toBe('mig-7');
  });

  it('drops pinned widget scopes so no widget escapes the migration', () => {
    const applied = applyToMigration(saved, 'mig-7');
    expect(scopedWidgets(applied).map((w) => w.scope)).toEqual([
      'mig-7',
      'mig-7',
    ]);
  });

  it('leaves the widget spec otherwise untouched', () => {
    const applied = applyToMigration(saved, 'mig-7');
    expect(applied.name).toBe('Cutover risk');
    expect(applied.widgets.map((w) => w.view)).toEqual(['bar', 'pie']);
    expect(applied.widgets[0].metrics).toEqual(saved.widgets[0].metrics);
  });
});

describe('scopeWidget — timescale override', () => {
  const override = { from: '-P7D' };

  it('overrides a time-series widget timeRange', () => {
    const tsWidget = {
      view: 'timeSeries' as const,
      timeRange: { from: '-P30D' },
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { Mode: 'occupancy' }],
      ],
    };
    const scoped = scopeWidget(dashboard, tsWidget, override);
    expect(scoped.timeRange).toEqual(override);
  });

  it('imposes the window on current-state (bar/pie) widgets too', () => {
    // The override applies to all widgets (CloudWatch-style); the bar gets the
    // window and the UI default Mode:transitions injected to satisfy the contract.
    const scoped = scopeWidget(dashboard, dashboard.widgets[0], override);
    expect(scoped.timeRange).toEqual(override);
    expect(scoped.metrics[0]).toEqual([
      'Resources/Platform',
      'Resource',
      'Count',
      { Mode: 'transitions' },
    ]);
  });

  it('preserves an existing Mode rather than injecting the default', () => {
    const tsWidget = {
      view: 'timeSeries' as const,
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { Mode: 'occupancy' }],
      ],
    };
    const scoped = scopeWidget(dashboard, tsWidget, override);
    expect(scoped.metrics[0]).toEqual([
      'Resources/Platform',
      'Resource',
      'Count',
      { Mode: 'occupancy' },
    ]);
  });

  it('leaves metrics untouched when there is no window', () => {
    // No override and the bar has no timeRange → no Mode is injected.
    const scoped = scopeWidget(dashboard, dashboard.widgets[0]);
    expect(scoped.timeRange).toBeUndefined();
    expect(scoped.metrics[0]).toEqual([
      'Resources/Platform',
      'Resource',
      'Count',
    ]);
  });

  it("falls back to the widget's own range when no override", () => {
    const tsWidget = {
      view: 'timeSeries' as const,
      timeRange: { from: '-P30D' },
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { Mode: 'occupancy' }],
      ],
    };
    expect(scopeWidget(dashboard, tsWidget).timeRange).toEqual({
      from: '-P30D',
    });
  });
});

describe('dateRangeToTimeRange', () => {
  it('returns null for an empty value', () => {
    expect(dateRangeToTimeRange(null)).toBeNull();
  });

  it('maps an absolute value to from/to', () => {
    expect(
      dateRangeToTimeRange({
        type: 'absolute',
        startDate: '2026-06-01T00:00:00Z',
        endDate: '2026-06-30T00:00:00Z',
      }),
    ).toEqual({ from: '2026-06-01T00:00:00Z', to: '2026-06-30T00:00:00Z' });
  });

  it('maps relative day/hour/minute/second to an "ago" ISO duration', () => {
    expect(
      dateRangeToTimeRange({ type: 'relative', amount: 30, unit: 'day' }),
    ).toEqual({ from: '-P30D' });
    expect(
      dateRangeToTimeRange({ type: 'relative', amount: 6, unit: 'hour' }),
    ).toEqual({ from: '-PT6H' });
    expect(
      dateRangeToTimeRange({ type: 'relative', amount: 15, unit: 'minute' }),
    ).toEqual({ from: '-PT15M' });
    expect(
      dateRangeToTimeRange({ type: 'relative', amount: 45, unit: 'second' }),
    ).toEqual({ from: '-PT45S' });
  });
});

describe('widgetSpan', () => {
  it('defaults to a half-width (2-col) 4-row tile', () => {
    expect(widgetSpan({ view: 'bar', metrics: [] })).toEqual({
      columnSpan: 2,
      rowSpan: 4,
    });
  });

  it('uses width/height when provided', () => {
    expect(
      widgetSpan({ view: 'pie', metrics: [], width: 4, height: 6 }),
    ).toEqual({ columnSpan: 4, rowSpan: 6 });
  });

  it('clamps width to 1..6 and floors rowSpan at 2', () => {
    expect(widgetSpan({ view: 'bar', metrics: [], width: 99 }).columnSpan).toBe(
      6,
    );
    expect(widgetSpan({ view: 'bar', metrics: [], height: 1 }).rowSpan).toBe(2);
  });
});

describe('bucketAxis', () => {
  const now = Date.parse('2026-07-01T12:30:00Z');

  it('generates daily labels spanning the full requested window', () => {
    // -P3D from noon → truncates to day start, one label per day up to `to`.
    expect(bucketAxis({ from: '-P3D' }, now)).toEqual([
      '2026-06-28',
      '2026-06-29',
      '2026-06-30',
      '2026-07-01',
    ]);
  });

  it('generates hourly labels for short windows (SQLite strftime shape)', () => {
    expect(bucketAxis({ from: '-PT2H' }, now)).toEqual([
      '2026-07-01 10:00:00',
      '2026-07-01 11:00:00',
      '2026-07-01 12:00:00',
    ]);
  });

  it('honours an explicit bucket over the auto choice', () => {
    expect(bucketAxis({ from: '-P2D', bucket: 'month' }, now)).toEqual([
      '2026-06-01',
      '2026-07-01',
    ]);
  });

  it('resolves absolute bounds', () => {
    expect(
      bucketAxis(
        {
          from: '2026-06-29T00:00:00Z',
          to: '2026-07-01T00:00:00Z',
          bucket: 'day',
        },
        now,
      ),
    ).toEqual(['2026-06-29', '2026-06-30', '2026-07-01']);
  });

  // The backend's recursive bucket CTE emits buckets while `b < end`, so the
  // bucket equal to a boundary-aligned `to` is included. The axis must match or
  // that final bucket's datapoint is silently dropped from the chart.
  it('includes the bucket whose start equals a boundary-aligned `to`', () => {
    expect(
      bucketAxis(
        {
          from: '2026-07-01T09:00:00Z',
          to: '2026-07-01T11:00:00Z',
          bucket: 'hour',
        },
        now,
      ),
    ).toEqual([
      '2026-07-01 09:00:00',
      '2026-07-01 10:00:00',
      '2026-07-01 11:00:00',
    ]);
  });
});

describe('date range validators', () => {
  const complete = {
    type: 'absolute' as const,
    startDate: '2026-06-01',
    endDate: '2026-06-30',
  };
  const relative = {
    type: 'relative' as const,
    amount: 6,
    unit: 'hour' as const,
  };

  it('isValidRange accepts a complete absolute range', () => {
    expect(isValidRange(complete).valid).toBe(true);
  });

  it('isValidRange rejects an absolute range missing an endpoint', () => {
    expect(isValidRange({ ...complete, endDate: '' }).valid).toBe(false);
  });

  it('isValidRange treats a null range as valid (no selection is allowed)', () => {
    expect(isValidRange(null).valid).toBe(true);
  });

  it('requireRange rejects a null range', () => {
    const result = requireRange(null);
    expect(result.valid).toBe(false);
  });

  it('requireRange defers to isValidRange for a non-null range', () => {
    expect(requireRange(complete).valid).toBe(true);
    expect(requireRange(relative).valid).toBe(true);
    expect(requireRange({ ...complete, startDate: '' }).valid).toBe(false);
  });
});

/**
 * The dashboard picker has two sequential waits — the permission answer, then the read
 * it gates — and a status that only covers the first flips to "finished" while the read
 * is still in flight, offering just the Create and Custom sentinels. That reads as
 * "you have no dashboards" at the one moment nothing has been fetched.
 */
describe('dashboardPickerStatus', () => {
  const status = (
    waitingForPermission: boolean,
    fetching: boolean,
    hasData: boolean,
  ) => dashboardPickerStatus({ waitingForPermission, fetching, hasData });

  it('loads while the permission answer is still coming', () => {
    expect(status(true, false, false)).toBe('loading');
  });

  it('keeps loading through the read the permission answer unlocks', () => {
    // The gap this exists for: permission resolved, read in flight, nothing fetched.
    expect(status(false, true, false)).toBe('loading');
  });

  it('settles once the dashboards have arrived', () => {
    expect(status(false, false, true)).toBe('finished');
  });

  it('settles — rather than spinning forever — when the caller may not read them', () => {
    // A disabled query never fetches and never has data, so keying this off a
    // "pending" flag instead of a fetching one would spin for the rest of the session.
    expect(status(false, false, false)).toBe('finished');
  });

  it('does not blank a list that is already on screen during a refetch', () => {
    // `refetch()` runs after a save or delete; the list is still valid meanwhile.
    expect(status(false, true, true)).toBe('finished');
  });
});
