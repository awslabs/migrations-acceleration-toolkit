/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Widget } from '../../schema/metrics.js';
import {
  ENGINE,
  EXEC,
  byKey,
  createTestStore,
  type TestStore,
} from './test-support.js';

let harness: ReturnType<typeof createTestStore>;
let store: TestStore['store'];
let ctx: TestStore['ctx'];
let ingest: TestStore['ingest'];

beforeEach(() => {
  harness = createTestStore();
  ({ store, ctx, ingest } = harness);
  store.registerEngineDimensions(ENGINE, [
    { key: '$.region' },
    { key: '$.storageGb' },
  ]);
});

afterEach(() => harness.close());

/** Seed a small inventory: 3 databases across 2 regions, varied status/storage. */
function seed() {
  ingest('2026-06-24T10:00:00Z', [
    {
      resource_id: 'db-1',
      resource_type: 'database',
      name: 'a',
      status: 'completed',
      region: 'us-east-1',
      storageGb: 100,
    },
    {
      resource_id: 'db-2',
      resource_type: 'database',
      name: 'b',
      status: 'completed',
      region: 'us-east-1',
      storageGb: 200,
    },
    {
      resource_id: 'db-3',
      resource_type: 'database',
      name: 'c',
      status: 'assessed',
      region: 'eu-west-1',
      storageGb: 50,
    },
  ]);
}

describe('getMetricData — count by status', () => {
  it('returns one datum per status group', () => {
    seed();
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
      ],
    };
    const [series] = store.getMetricData(widget);
    expect(byKey(series)).toEqual({ completed: 2, assessed: 1 });
    expect(series.label).toBe('Resource by status');
  });
});

describe('getMetricData — sum of an engine dimension by region', () => {
  it('aggregates storage per region via json_extract', () => {
    seed();
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      metrics: [
        ['Resources/Engine', 'storageGb', 'Sum', { GroupBy: 'region' }],
      ],
    };
    const [series] = store.getMetricData(widget);
    expect(byKey(series)).toEqual({ 'us-east-1': 300, 'eu-west-1': 50 });
  });
});

describe('getMetricData — grouped rows with a null dimension', () => {
  it('labels the null group with a placeholder rather than the series label', () => {
    seed();
    // db-4 carries no `region` (null); db-5 carries an empty-string `region`.
    // Both must fold into the same placeholder bucket, not a blank/invisible one.
    ingest('2026-06-24T10:05:00Z', [
      {
        resource_id: 'db-4',
        resource_type: 'database',
        name: 'd',
        status: 'assessed',
        storageGb: 25,
      },
      {
        resource_id: 'db-5',
        resource_type: 'database',
        name: 'e',
        status: 'assessed',
        region: '',
        storageGb: 15,
      },
    ]);
    const [series] = store.getMetricData({
      view: 'bar',
      scope: 'global',
      metrics: [
        ['Resources/Engine', 'storageGb', 'Sum', { GroupBy: 'region' }],
      ],
    });
    expect(byKey(series)).toEqual({
      'us-east-1': 300,
      'eu-west-1': 50,
      '(no value)': 40,
    });
  });
});

describe('getMetricData — filter + scalar', () => {
  it('counts only matching rows and returns a keyless scalar', () => {
    seed();
    const widget: Widget = {
      view: 'pie',
      scope: 'global',
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { Filter: { status: 'completed' } },
        ],
      ],
    };
    const [series] = store.getMetricData(widget);
    expect(series.data).toEqual([{ keys: [], value: 2 }]);
  });
});

describe('getMetricData — scope', () => {
  it('restricts to a single migration', () => {
    seed();
    // A second migration's resource that must not be counted under EXEC scope.
    store.processInventory({
      context: ctx('2026-06-24T10:00:00Z', 'mig-2'),
      inventory: [
        {
          resource_id: 'db-9',
          resource_type: 'database',
          name: 'z',
          status: 'completed',
          region: 'us-east-1',
          storageGb: 999,
        },
      ],
    });

    const scoped = store.getMetricData({
      view: 'bar',
      scope: EXEC,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { Filter: { status: 'completed' } },
        ],
      ],
    });
    expect(scoped[0].data).toEqual([{ keys: [], value: 2 }]);

    const global = store.getMetricData({
      view: 'bar',
      scope: 'global',
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { Filter: { status: 'completed' } },
        ],
      ],
    });
    expect(global[0].data).toEqual([{ keys: [], value: 3 }]);
  });
});

describe('getMetricData — multi-dimensional breakdown', () => {
  it('returns one datum per (execution_id, status) tuple', () => {
    seed();
    store.processInventory({
      context: ctx('2026-06-24T10:00:00Z', 'mig-2'),
      inventory: [
        {
          resource_id: 'db-9',
          resource_type: 'database',
          name: 'z',
          status: 'assessed',
          region: 'us-east-1',
          storageGb: 10,
        },
      ],
    });
    const [series] = store.getMetricData({
      view: 'table',
      scope: 'global',
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: ['execution_id', 'status'] },
        ],
      ],
    });
    expect(series.label).toBe('Resource by execution_id, status');
    const tuples = Object.fromEntries(
      series.data.map((datum) => [datum.keys.join('|'), datum.value]),
    );
    expect(tuples).toEqual({
      'mig-1|completed': 2,
      'mig-1|assessed': 1,
      'mig-2|assessed': 1,
    });
  });
});

describe('getMetricData — multiple metrics', () => {
  it('returns one series per metric', () => {
    seed();
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
        ['Resources/Engine', 'storageGb', 'Sum', { GroupBy: 'region' }],
      ],
    };
    const series = store.getMetricData(widget);
    expect(series).toHaveLength(2);
    expect(series[0].label).toBe('Resource by status');
    expect(series[1].label).toBe('storageGb by region');
  });
});

describe('getMetricData — excludes deleted resources', () => {
  it('does not count tombstoned rows', () => {
    seed();
    store.deleteResource(
      {
        source: 'platform',
        engine_name: ENGINE,
        execution_id: EXEC,
        occurred_at: '2026-06-24T11:00:00Z',
      },
      'db-3',
    );
    const [series] = store.getMetricData({
      view: 'bar',
      scope: 'global',
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
      ],
    });
    expect(byKey(series)).toEqual({ completed: 2 }); // the assessed (db-3) is gone
  });
});
