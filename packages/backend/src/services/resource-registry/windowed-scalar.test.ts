/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WidgetSchema, type Widget } from '../../schema/metrics.js';
import type { Dimension } from '../../schema/resource-registry.js';
import {
  ENGINE,
  byKey,
  createTestStore,
  type TestStore,
} from './test-support.js';

let harness: ReturnType<typeof createTestStore>;
let store: TestStore['store'];
let push: TestStore['push'];
let ingest: TestStore['ingest'];

const WINDOW = {
  from: '2026-06-01',
  to: '2026-06-30',
  bucket: 'day' as const,
};

beforeEach(() => {
  harness = createTestStore();
  ({ store, push, ingest } = harness);
});

afterEach(() => harness.close());

describe('windowed scalar — transitions in range (Mode: transitions)', () => {
  it('counts resources that entered a status during the window, grouped', () => {
    // db-1 reaches completed inside the window; db-2 inside; db-3 before it.
    push('2026-05-20T10:00:00Z', 'assessed', 'db-3');
    push('2026-05-21T10:00:00Z', 'completed', 'db-3'); // before window
    push('2026-06-02T10:00:00Z', 'assessed', 'db-1');
    push('2026-06-03T10:00:00Z', 'completed', 'db-1'); // in window
    push('2026-06-04T10:00:00Z', 'assessed', 'db-2'); // in window (entered assessed)
    push('2026-06-05T10:00:00Z', 'completed', 'db-2'); // in window

    const widget: Widget = WidgetSchema.parse({
      view: 'bar',
      scope: 'global',
      timeRange: { from: '2026-06-01', to: '2026-06-30', bucket: 'day' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'transitions' },
        ],
      ],
    });
    const [series] = store.getMetricData(widget);
    // Entered-during-window: completed twice (db-1, db-2), assessed twice
    // (db-1, db-2). db-3's completed was before the window → not counted.
    expect(byKey(series)).toEqual({ completed: 2, assessed: 2 });
  });

  it('as a single filtered scalar: "how many entered completed this window"', () => {
    push('2026-06-02T10:00:00Z', 'completed', 'db-1');
    push('2026-06-03T10:00:00Z', 'completed', 'db-2');
    push('2026-05-01T10:00:00Z', 'completed', 'db-3'); // before window

    const widget: Widget = WidgetSchema.parse({
      view: 'bar',
      scope: 'global',
      timeRange: { from: '2026-06-01', to: '2026-06-30', bucket: 'day' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { Filter: { status: 'completed' }, Mode: 'transitions' },
        ],
      ],
    });
    const [series] = store.getMetricData(widget);
    expect(series.data).toEqual([{ keys: [], value: 2 }]);
  });

  // The window is half-open: `>= from AND < to`. Both ends are asserted here
  // because an off-by-one at either shifts the count silently.
  it('includes an event exactly at `from` and excludes one exactly at `to`', () => {
    for (const id of ['db-from', 'db-inside', 'db-to']) {
      push('2026-05-20T10:00:00Z', 'assessed', id);
    }
    push('2026-06-01T00:00:00Z', 'completed', 'db-from'); // exactly `from`
    push('2026-06-15T10:00:00Z', 'completed', 'db-inside');
    push('2026-06-30T00:00:00Z', 'completed', 'db-to'); // exactly `to`

    const widget: Widget = WidgetSchema.parse({
      view: 'bar',
      scope: 'global',
      timeRange: WINDOW,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { Filter: { status: 'completed' }, Mode: 'transitions' },
        ],
      ],
    });
    const [series] = store.getMetricData(widget);
    expect(series.data).toEqual([{ keys: [], value: 2 }]);
  });
});

describe('windowed scalar — snapshot at end (Mode: occupancy)', () => {
  it('counts what each resource IS as of the range end, grouped', () => {
    // db-1 ends completed; db-2 ends in_progress; both alive at range end.
    push('2026-06-02T10:00:00Z', 'assessed', 'db-1');
    push('2026-06-10T10:00:00Z', 'completed', 'db-1');
    push('2026-06-05T10:00:00Z', 'in_progress', 'db-2');

    const widget: Widget = WidgetSchema.parse({
      view: 'pie',
      scope: 'global',
      timeRange: { from: '2026-06-01', to: '2026-06-30', bucket: 'day' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    });
    const [series] = store.getMetricData(widget);
    // As of 06-30: db-1 completed, db-2 in_progress.
    expect(byKey(series)).toEqual({ completed: 1, in_progress: 1 });
  });

  it('reflects state as of the range end, not now', () => {
    push('2026-06-02T10:00:00Z', 'assessed', 'db-1');
    push('2026-06-20T10:00:00Z', 'completed', 'db-1'); // after the range end

    const widget: Widget = WidgetSchema.parse({
      view: 'bar',
      scope: 'global',
      timeRange: { from: '2026-06-01', to: '2026-06-10', bucket: 'day' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    });
    const [series] = store.getMetricData(widget);
    // As of 06-10 the resource is still assessed (completed happened later).
    expect(byKey(series)).toEqual({ assessed: 1 });
  });

  it('groups by two dimensions (status × execution) without dropping either', () => {
    const at = (
      id: string,
      status: 'completed' | 'in_progress',
      exec: string,
    ) =>
      harness.store.processInventory({
        context: harness.ctx('2026-06-05T10:00:00Z', exec),
        inventory: [
          { resource_id: id, resource_type: 'database', name: id, status },
        ],
      });
    at('db-1', 'completed', 'mig-1');
    at('db-2', 'completed', 'mig-1');
    at('db-3', 'completed', 'mig-2');
    at('db-4', 'in_progress', 'mig-2');

    const widget: Widget = WidgetSchema.parse({
      view: 'bar',
      scope: 'global',
      timeRange: { from: '2026-06-01', to: '2026-06-30', bucket: 'day' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: ['status', 'execution_id'], Mode: 'occupancy' },
        ],
      ],
    });
    const [series] = store.getMetricData(widget);
    // Both dimensions survive: the tuple, not just status, keys each datum.
    expect(byKey(series)).toEqual({
      'completed,mig-1': 2,
      'completed,mig-2': 1,
      'in_progress,mig-2': 1,
    });
  });
});

/**
 * Aggregating a numeric measure rather than counting rows. The measure is read
 * out of each event's `payload`, which is a different resolution path from the
 * current-state compiler's tag lookup — and one where a mistake yields a
 * plausible wrong total rather than an error.
 */
describe('windowed scalar — numeric measures (Mode: occupancy)', () => {
  const DIMENSIONS: Dimension[] = [
    { key: '$.storageAllocatedGb', type: 'number', unit: 'GB' },
  ];

  const item = (id: string, status: string, storageAllocatedGb: number) => ({
    resource_id: id,
    resource_type: 'database',
    name: id,
    status: status as never,
    storageAllocatedGb,
  });

  // db-1 revises its storage from 100 to 150 when it completes, so every total
  // below distinguishes the latest event from the create.
  function seedStorage() {
    store.registerEngineDimensions(ENGINE, DIMENSIONS);
    ingest('2026-06-02T10:00:00Z', [
      item('db-1', 'discovered', 100),
      item('db-2', 'discovered', 200),
      item('db-3', 'discovered', 300),
    ]);
    ingest('2026-06-05T10:00:00Z', [
      item('db-1', 'completed', 150),
      item('db-2', 'completed', 200),
    ]);
  }

  const measure = (
    statistic: 'Sum' | 'Average' | 'Min' | 'Max',
    modifier: Record<string, unknown>,
  ): number => {
    const widget: Widget = WidgetSchema.parse({
      view: 'bar',
      scope: 'global',
      timeRange: WINDOW,
      metrics: [
        ['Resources/Engine', 'storageAllocatedGb', statistic, modifier],
      ],
    });
    return store.getMetricData(widget)[0].data[0].value;
  };

  it('sums the measure from the latest event per resource', () => {
    seedStorage();
    expect(measure('Sum', { Mode: 'occupancy' })).toBe(650);
  });

  it('applies a Filter before aggregating', () => {
    seedStorage();
    expect(
      measure('Sum', {
        Filter: { 'Resources/Platform:status': 'completed' },
        Mode: 'occupancy',
      }),
    ).toBe(350);
  });

  it('supports Min, Max and Average over the same latest-event set', () => {
    seedStorage();
    expect(measure('Min', { Mode: 'occupancy' })).toBe(150);
    expect(measure('Max', { Mode: 'occupancy' })).toBe(300);
    expect(
      measure('Average', {
        Filter: { 'Resources/Platform:status': 'completed' },
        Mode: 'occupancy',
      }),
    ).toBe(175);
  });

  it('groups a numeric measure by a Platform dimension', () => {
    seedStorage();
    const widget: Widget = WidgetSchema.parse({
      view: 'bar',
      scope: 'global',
      timeRange: WINDOW,
      metrics: [
        [
          'Resources/Engine',
          'storageAllocatedGb',
          'Sum',
          { GroupBy: 'Resources/Platform:status', Mode: 'occupancy' },
        ],
      ],
    });
    const [series] = store.getMetricData(widget);
    expect(byKey(series)).toEqual({ completed: 350, discovered: 300 });
  });
});

/**
 * The three compilers — current state, occupancy, transitions — describe the same
 * reality from different sources, so they can check each other. Every metric here
 * names two fields (a group axis and a filter), which is the shape where a single
 * fixed-expectation test is easy to get wrong in both places at once; comparing
 * paths instead means one of them has to be right.
 */
describe('cross-path equivalence', () => {
  // Two executions so `execution_id` is a static axis with real variance, and one
  // deleted resource that never completed — absent from every path below without
  // disturbing the terminal-status invariant.
  function seedFleet() {
    const at = (id: string, status: string, exec: string, occurredAt: string) =>
      store.processInventory({
        context: harness.ctx(occurredAt, exec),
        inventory: [
          {
            resource_id: id,
            resource_type: 'database',
            name: id,
            status: status as never,
          },
        ],
      });

    at('db-1', 'assessed', 'mig-1', '2026-06-02T10:00:00Z');
    at('db-1', 'completed', 'mig-1', '2026-06-10T10:00:00Z');
    at('db-2', 'in_progress', 'mig-1', '2026-06-05T10:00:00Z');
    at('db-3', 'assessed', 'mig-2', '2026-06-03T10:00:00Z');
    at('db-3', 'completed', 'mig-2', '2026-06-08T10:00:00Z');
    at('db-4', 'assessed', 'mig-2', '2026-06-04T10:00:00Z');
    at('db-4', 'completed', 'mig-2', '2026-06-09T10:00:00Z');
    at('db-5', 'assessed', 'mig-1', '2026-06-03T10:00:00Z');
    store.deleteResource(
      {
        source: 'platform',
        engine_name: ENGINE,
        execution_id: 'mig-1',
        occurred_at: '2026-06-06T10:00:00Z',
      },
      'db-5',
    );
  }

  const grouped = (widget: unknown) =>
    byKey(store.getMetricData(WidgetSchema.parse(widget))[0]);

  const metric = (modifier: Record<string, unknown>) => [
    'Resources/Platform',
    'Resource',
    'Count',
    modifier,
  ];

  it('occupancy at the window end equals the current-state metric', () => {
    seedFleet();
    const occupancy = grouped({
      view: 'bar',
      scope: 'global',
      timeRange: WINDOW,
      metrics: [metric({ GroupBy: 'status', Mode: 'occupancy' })],
    });
    const currentState = grouped({
      view: 'bar',
      scope: 'global',
      metrics: [metric({ GroupBy: 'status' })],
    });

    // Guard against both paths agreeing by returning nothing.
    expect(Object.keys(occupancy).length).toBeGreaterThan(0);
    expect(occupancy).toEqual(currentState);
  });

  it('transitions into a terminal status equal its occupancy, per execution', () => {
    seedFleet();
    // Holds because `completed` is terminal here, the window covers all history,
    // and nothing that completed was deleted. Grouping by `execution_id` — which
    // never appears in an event's `changed` list — is what makes this a real
    // check: a transitions metric that keys off its group axis finds nothing.
    const modifier = (Mode: string) => ({
      GroupBy: 'execution_id',
      Filter: { status: 'completed' },
      Mode,
    });

    const entered = grouped({
      view: 'bar',
      scope: 'global',
      timeRange: WINDOW,
      metrics: [metric(modifier('transitions'))],
    });
    const occupying = grouped({
      view: 'bar',
      scope: 'global',
      timeRange: WINDOW,
      metrics: [metric(modifier('occupancy'))],
    });

    expect(Object.keys(entered).length).toBeGreaterThan(0);
    expect(entered).toEqual(occupying);
  });
});

describe('explicit-Mode validation', () => {
  it('rejects a windowed widget whose metric omits Mode', () => {
    const result = WidgetSchema.safeParse({
      view: 'bar',
      scope: 'global',
      timeRange: { from: '2026-06-01', to: '2026-06-30', bucket: 'day' },
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
      ],
    });
    expect(result.success).toBe(false);
  });

  it('rejects a timeSeries widget without a timeRange', () => {
    const result = WidgetSchema.safeParse({
      view: 'timeSeries',
      scope: 'global',
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
      ],
    });
    expect(result.success).toBe(false);
  });

  it('allows a current-state widget (no window) without Mode', () => {
    const result = WidgetSchema.safeParse({
      view: 'bar',
      scope: 'global',
      metrics: [
        ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
      ],
    });
    expect(result.success).toBe(true);
  });
});

describe('multi-dimensional GroupBy validation', () => {
  const multiDim = {
    scope: 'global',
    metrics: [
      [
        'Resources/Platform',
        'Resource',
        'Count',
        { GroupBy: ['execution_id', 'status'] },
      ],
    ],
  };

  it('rejects a multi-dimensional metric on a timeSeries view', () => {
    expect(
      WidgetSchema.safeParse({
        ...multiDim,
        view: 'timeSeries',
        timeRange: { from: '-P7D' },
        metrics: [
          [
            'Resources/Platform',
            'Resource',
            'Count',
            { GroupBy: ['execution_id', 'status'], Mode: 'occupancy' },
          ],
        ],
      }).success,
    ).toBe(false);
  });

  it('allows a multi-dimensional metric on bar/table', () => {
    for (const view of ['bar', 'table'] as const) {
      expect(WidgetSchema.safeParse({ ...multiDim, view }).success).toBe(true);
    }
  });

  const window = {
    from: '2026-06-01',
    to: '2026-06-30',
    bucket: 'day',
  } as const;

  it('rejects a multi-dimensional transitions metric on any view', () => {
    for (const view of ['bar', 'table'] as const) {
      expect(
        WidgetSchema.safeParse({
          view,
          scope: 'global',
          timeRange: window,
          metrics: [
            [
              'Resources/Platform',
              'Resource',
              'Count',
              { GroupBy: ['status', 'execution_id'], Mode: 'transitions' },
            ],
          ],
        }).success,
      ).toBe(false);
    }
  });

  it('allows a multi-dimensional occupancy metric on bar/table', () => {
    for (const view of ['bar', 'table'] as const) {
      expect(
        WidgetSchema.safeParse({
          view,
          scope: 'global',
          timeRange: window,
          metrics: [
            [
              'Resources/Platform',
              'Resource',
              'Count',
              { GroupBy: ['status', 'execution_id'], Mode: 'occupancy' },
            ],
          ],
        }).success,
      ).toBe(true);
    }
  });
});
