/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Widget } from '../../schema/metrics.js';
import type { Dimension } from '../../schema/resource-registry.js';
import {
  ENGINE,
  EXEC,
  byKey as line,
  byLabel,
  createTestStore,
  type TestStore,
} from './test-support.js';

let harness: ReturnType<typeof createTestStore>;
let store: TestStore['store'];
let push: TestStore['push'];
let ingest: TestStore['ingest'];

beforeEach(() => {
  harness = createTestStore();
  ({ store, push, ingest } = harness);
});

afterEach(() => harness.close());

/** A single resource walked through statuses over three days. */
function seedTimeline() {
  push('2026-06-01T10:00:00Z', 'assessed');
  push('2026-06-02T10:00:00Z', 'in_progress');
  push('2026-06-03T10:00:00Z', 'completed');
}

const RANGE = { from: '2026-06-01', to: '2026-06-04', bucket: 'day' as const };

describe('time-series occupancy (Mode: occupancy)', () => {
  it('carries each status forward — exactly one resource alive per bucket', () => {
    seedTimeline();
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    };
    const series = store.getMetricData(widget);
    const byStatus = byLabel(series);

    // assessed: present 06-01 only (it moved to in_progress on 06-02).
    expect(byStatus.assessed['2026-06-01']).toBe(1);
    expect(byStatus.assessed['2026-06-02']).toBeUndefined();
    // in_progress: occupies 06-02.
    expect(byStatus.in_progress['2026-06-02']).toBe(1);
    // completed: from 06-03 and carried forward to 06-04 (occupancy).
    expect(byStatus.completed['2026-06-03']).toBe(1);
    expect(byStatus.completed['2026-06-04']).toBe(1);
  });

  it('drops a resource from buckets after it is deleted', () => {
    seedTimeline();
    store.deleteResource(
      {
        source: 'platform',
        engine_name: ENGINE,
        execution_id: EXEC,
        occurred_at: '2026-06-04T10:00:00Z',
      },
      'db-1',
    );
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    };
    const series = store.getMetricData(widget);
    const completed = series.find((s) => s.label === 'completed');
    // completed on 06-03, but gone on 06-04 (deleted that day).
    expect(line(completed!)['2026-06-03']).toBe(1);
    expect(line(completed!)['2026-06-04']).toBeUndefined();
  });
});

describe('time-series transitions (Mode: transitions)', () => {
  it('counts only the bucket where the field moved to the target value', () => {
    seedTimeline();
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { Filter: { status: 'completed' }, Mode: 'transitions' },
        ],
      ],
    };
    const series = store.getMetricData(widget);
    // Exactly one "entered completed" event, on 06-03 — not carried forward.
    expect(series).toHaveLength(1);
    const byBucket = line(series[0]);
    expect(byBucket['2026-06-03']).toBe(1);
    expect(byBucket['2026-06-04']).toBeUndefined();
    expect(byBucket['2026-06-02']).toBeUndefined();
  });

  it('does not recount a later full-state event that still carries the value', () => {
    seedTimeline();
    // Re-push completed on a later day (no change to status → not in `changed`).
    push('2026-06-04T10:00:00Z', 'completed');
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { Filter: { status: 'completed' }, Mode: 'transitions' },
        ],
      ],
    };
    const [series] = store.getMetricData(widget);
    const byBucket = line(series);
    // Still only counted once, on the day it actually transitioned.
    expect(byBucket['2026-06-03']).toBe(1);
    expect(byBucket['2026-06-04']).toBeUndefined();
  });
});

describe('time-series — hour bucket', () => {
  it('buckets occupancy by hour', () => {
    push('2026-06-01T09:15:00Z', 'assessed');
    push('2026-06-01T11:45:00Z', 'completed');
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: {
        from: '2026-06-01T09:00:00Z',
        to: '2026-06-01T12:00:00Z',
        bucket: 'hour',
      },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    };
    const series = store.getMetricData(widget);
    const byStatus = byLabel(series);

    // assessed occupies the 09:00 and 10:00 buckets, then moves to completed.
    expect(byStatus.assessed['2026-06-01 09:00:00']).toBe(1);
    expect(byStatus.assessed['2026-06-01 10:00:00']).toBe(1);
    expect(byStatus.assessed['2026-06-01 11:00:00']).toBeUndefined();
    // completed from the 11:00 bucket, carried to 12:00.
    expect(byStatus.completed['2026-06-01 11:00:00']).toBe(1);
    expect(byStatus.completed['2026-06-01 12:00:00']).toBe(1);
  });
});

/**
 * Aggregating a numeric measure instead of counting rows. The windowed compilers
 * read the measure out of each event's `payload`, a different resolution path
 * from the current-state compiler's tag lookup — and one where a mistake yields a
 * plausible wrong total rather than an error. `db-1` revises its storage upward
 * when it completes, so each assertion distinguishes "latest event in the bucket"
 * from "the create" or "the projection".
 */
describe('time-series — numeric measures', () => {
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

  //  06-01  db-1 100 / db-2 200 / db-3 300, all discovered  → 600
  //  06-03  db-1 completes at 150, db-2 at 200; db-3 stays  → 650
  function seedStorage() {
    store.registerEngineDimensions(ENGINE, DIMENSIONS);
    ingest('2026-06-01T10:00:00Z', [
      item('db-1', 'discovered', 100),
      item('db-2', 'discovered', 200),
      item('db-3', 'discovered', 300),
    ]);
    ingest('2026-06-03T10:00:00Z', [
      item('db-1', 'completed', 150),
      item('db-2', 'completed', 200),
    ]);
  }

  it('sums per bucket, following the measure as it is revised', () => {
    seedStorage();
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Engine',
          'storageAllocatedGb',
          'Sum',
          { Mode: 'occupancy' },
        ],
      ],
    };
    const [series] = store.getMetricData(widget);
    const byBucket = line(series);
    expect(byBucket['2026-06-01']).toBe(600);
    expect(byBucket['2026-06-02']).toBe(600);
    // db-1's revision from 100 to 150 lands on 06-03 and carries forward.
    expect(byBucket['2026-06-03']).toBe(650);
    expect(byBucket['2026-06-04']).toBe(650);
  });

  // The group reference and the measure reference are both bound parameters in
  // the SELECT, so this pins their order as well as the values.
  it('splits a bucketed numeric measure by a grouped dimension', () => {
    seedStorage();
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Engine',
          'storageAllocatedGb',
          'Sum',
          { GroupBy: 'Resources/Platform:status', Mode: 'occupancy' },
        ],
      ],
    };
    const byStatus = byLabel(store.getMetricData(widget));
    expect(byStatus.discovered['2026-06-01']).toBe(600);
    expect(byStatus.discovered['2026-06-03']).toBe(300);
    expect(byStatus.completed['2026-06-01']).toBeUndefined();
    expect(byStatus.completed['2026-06-03']).toBe(350);
  });
});

describe('time-series — window boundaries', () => {
  it('places an event at a bucket boundary in that bucket, not the previous', () => {
    push('2026-05-20T10:00:00Z', 'discovered');
    push('2026-06-03T00:00:00Z', 'completed'); // exactly midnight
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    };
    const byStatus = byLabel(store.getMetricData(widget));
    expect(byStatus.discovered['2026-06-02']).toBe(1);
    expect(byStatus.completed['2026-06-02']).toBeUndefined();
    expect(byStatus.completed['2026-06-03']).toBe(1);
  });

  it('carries state established before the window into the first bucket', () => {
    push('2026-05-20T10:00:00Z', 'discovered');
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    };
    const byStatus = byLabel(store.getMetricData(widget));
    // Occupancy has no lower bound: the only event predates `from` entirely.
    expect(byStatus.discovered['2026-06-01']).toBe(1);
    expect(byStatus.discovered['2026-06-04']).toBe(1);
  });
});

describe('time-series — month bucket', () => {
  it('buckets by month', () => {
    push('2026-05-15T10:00:00Z', 'assessed');
    push('2026-06-15T10:00:00Z', 'completed');
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: { from: '2026-05-01', to: '2026-06-30', bucket: 'month' },
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          { GroupBy: 'status', Mode: 'occupancy' },
        ],
      ],
    };
    const series = store.getMetricData(widget);
    const completed = series.find((s) => s.label === 'completed');
    expect(line(completed!)['2026-06-01']).toBe(1);
  });
});
