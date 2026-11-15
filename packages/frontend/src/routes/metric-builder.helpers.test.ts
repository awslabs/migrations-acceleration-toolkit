/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { Metric, Widget } from ':mat/backend';
import {
  defaultMetricFor,
  defaultMode,
  ensureWindowed,
  filterToTokens,
  isWindowed,
  parseWidget,
  primaryDimensionId,
  readMetric,
  statisticsFor,
  toMetric,
  tokensToFilter,
  type MetricDimension,
} from './metric-builder.helpers';

const status: MetricDimension = {
  namespace: 'Resources/Platform',
  key: 'status',
};
const storage: MetricDimension = {
  namespace: 'Resources/Engine',
  key: 'storageGb',
  unit: 'GB',
  numeric: true,
};

describe('readMetric / toMetric round-trip', () => {
  it('reads a bare count metric', () => {
    expect(readMetric(['Resources/Platform', 'Resource', 'Count'])).toEqual({
      namespace: 'Resources/Platform',
      measure: 'Resource',
      statistic: 'Count',
      groupBy: [],
      filter: undefined,
      mode: undefined,
    });
  });

  it('merges modifier objects into named fields', () => {
    expect(
      readMetric([
        'Resources/Platform',
        'Resource',
        'Count',
        { GroupBy: 'status', Mode: 'occupancy' },
      ]),
    ).toMatchObject({ groupBy: ['status'], mode: 'occupancy' });
  });

  it('round-trips a metric with filter + groupBy through toMetric', () => {
    const metric: Metric = [
      'Resources/Engine',
      'storageGb',
      'Sum',
      { Filter: { status: 'completed' }, GroupBy: 'Resources/Platform:status' },
    ];
    const parsed = readMetric(metric);
    expect(toMetric(parsed)).toEqual(metric);
  });

  it('round-trips a multi-dimensional groupBy', () => {
    const metric: Metric = [
      'Resources/Platform',
      'Resource',
      'Count',
      { GroupBy: ['execution_id', 'status'] },
    ];
    const parsed = readMetric(metric);
    expect(parsed.groupBy).toEqual(['execution_id', 'status']);
    expect(toMetric(parsed)).toEqual(metric);
  });

  it('omits the modifier object when there are no modifiers', () => {
    expect(
      toMetric({
        namespace: 'Resources/Engine',
        measure: 'storageGb',
        statistic: 'Sum',
        groupBy: [],
      }),
    ).toEqual(['Resources/Engine', 'storageGb', 'Sum']);
  });
});

describe('tokensToFilter / filterToTokens', () => {
  it('maps equality tokens to a filter map', () => {
    expect(
      tokensToFilter([
        { propertyKey: 'status', operator: '=', value: 'completed' },
        {
          propertyKey: 'Resources/Engine:region',
          operator: '=',
          value: 'us-east-1',
        },
      ]),
    ).toEqual({ status: 'completed', 'Resources/Engine:region': 'us-east-1' });
  });

  it('drops tokens without a property, value, or a non-= operator', () => {
    expect(
      tokensToFilter([
        { propertyKey: 'status', operator: '!=', value: 'completed' },
        { propertyKey: undefined, operator: '=', value: 'x' },
        { propertyKey: 'name', operator: '=', value: '' },
      ]),
    ).toEqual({});
  });

  it('round-trips a filter map through tokens', () => {
    const filter = { status: 'completed' };
    expect(tokensToFilter(filterToTokens(filter))).toEqual(filter);
  });

  it('emits = tokens from a filter map', () => {
    expect(filterToTokens({ status: 'completed' })).toEqual([
      { propertyKey: 'status', operator: '=', value: 'completed' },
    ]);
  });
});

describe('parseWidget', () => {
  it('accepts a valid widget object', () => {
    const result = parseWidget('{"view":"bar","metrics":[]}');
    expect(result).toEqual({ ok: true, widget: { view: 'bar', metrics: [] } });
  });

  it('rejects malformed JSON', () => {
    expect(parseWidget('{not json').ok).toBe(false);
  });

  it('rejects a widget without a metrics array', () => {
    const result = parseWidget('{"view":"bar"}');
    expect(result).toEqual({
      ok: false,
      error: 'A widget needs a "metrics" array.',
    });
  });
});

describe('primaryDimensionId', () => {
  it('is the measure for an aggregate metric', () => {
    expect(primaryDimensionId(['Resources/Engine', 'storageGb', 'Sum'])).toBe(
      'Resources/Engine:storageGb',
    );
  });

  it('is the grouped dimension for a sample count', () => {
    expect(
      primaryDimensionId([
        'Resources/Platform',
        'Resource',
        'Count',
        { GroupBy: 'status' },
      ]),
    ).toBe('Resources/Platform:status');
  });

  it('is null for an ungrouped count', () => {
    expect(
      primaryDimensionId(['Resources/Platform', 'Resource', 'Count']),
    ).toBeNull();
  });
});

describe('defaultMetricFor', () => {
  const widget: Widget = { view: 'bar', scope: 'global', metrics: [] };

  it('counts resources grouped by a categorical dimension', () => {
    expect(defaultMetricFor(status, widget)).toEqual([
      'Resources/Platform',
      'Resource',
      'Count',
      { GroupBy: 'status' },
    ]);
  });

  it('sums a numeric dimension', () => {
    expect(defaultMetricFor(storage, widget)).toEqual([
      'Resources/Engine',
      'storageGb',
      'Sum',
    ]);
  });

  it('adds Mode when the widget is windowed', () => {
    const windowed: Widget = { ...widget, timeRange: { from: '-P30D' } };
    expect(defaultMetricFor(status, windowed)).toEqual([
      'Resources/Platform',
      'Resource',
      'Count',
      { GroupBy: 'status', Mode: 'transitions' },
    ]);
  });
});

describe('ensureWindowed', () => {
  it('leaves a non-windowed widget untouched', () => {
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      metrics: [['Resources/Platform', 'Resource', 'Count']],
    };
    expect(ensureWindowed(widget)).toBe(widget);
  });

  it('adds the view-default Mode to metrics lacking one when windowed', () => {
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: { from: '-P30D' },
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
        ['Resources/Engine', 'storageGb', 'Sum', { Mode: 'transitions' }],
      ],
    };
    expect(ensureWindowed(widget).metrics).toEqual([
      [
        'Resources/Platform',
        'Resource',
        'Count',
        { GroupBy: 'status', Mode: 'occupancy' },
      ],
      ['Resources/Engine', 'storageGb', 'Sum', { Mode: 'transitions' }],
    ]);
  });

  it('backfills a default range when a timeSeries widget has none', () => {
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { Mode: 'occupancy' }],
      ],
    };
    expect(ensureWindowed(widget).timeRange).toEqual({ from: '-PT1H' });
  });

  it('replaces an empty range object so `from` is always present', () => {
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: {} as Widget['timeRange'],
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { Mode: 'occupancy' }],
      ],
    };
    expect(ensureWindowed(widget).timeRange).toEqual({ from: '-PT1H' });
  });
});

describe('statisticsFor / isWindowed / defaultMode', () => {
  it('offers only Count for a categorical dimension', () => {
    expect(statisticsFor(status)).toEqual(['Count']);
  });

  it('offers Count plus value statistics for a numeric dimension', () => {
    expect(statisticsFor(storage)).toEqual([
      'Count',
      'Sum',
      'Average',
      'Min',
      'Max',
    ]);
  });

  it('treats timeSeries or a set timeRange as windowed', () => {
    const base = { scope: 'global', metrics: [] };
    expect(isWindowed({ ...base, view: 'bar' })).toBe(false);
    expect(isWindowed({ ...base, view: 'timeSeries' })).toBe(true);
    expect(
      isWindowed({ ...base, view: 'bar', timeRange: { from: '-P7D' } }),
    ).toBe(true);
  });

  it('defaults a line to occupancy and a scalar to transitions', () => {
    expect(defaultMode('timeSeries')).toBe('occupancy');
    expect(defaultMode('bar')).toBe('transitions');
  });
});
