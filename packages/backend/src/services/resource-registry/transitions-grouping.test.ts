/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Dimension } from '../../schema/resource-registry.js';
import type { Widget } from '../../schema/metrics.js';
import {
  ENGINE,
  byKey,
  createTestStore,
  type TestStore,
} from './test-support.js';

/**
 * A transitions metric counts events whose `changed` list contains the field
 * being asked about. When a metric names more than one field — a `GroupBy` axis
 * plus a `Filter`, or two filters — no single event moves all of them, so the
 * tracked field cannot be "all of them" and cannot be inferred from position
 * either: `status` is the moving field whether it sits in the GroupBy or the
 * Filter.
 *
 * These cover the three shapes a user can write for "completions by region",
 * plus occupancy as a guard that the rule change is scoped to transitions.
 */

let harness: ReturnType<typeof createTestStore>;
let store: TestStore['store'];
let ingest: TestStore['ingest'];

const DIMENSIONS: Dimension[] = [{ key: '$.region', type: 'string' }];

const RANGE = { from: '2026-06-01', to: '2026-06-05', bucket: 'day' as const };

const FLEET = [
  { id: 'db-1', region: 'us-east-1' },
  { id: 'db-2', region: 'us-east-1' },
  { id: 'db-3', region: 'eu-west-1' },
];

beforeEach(() => {
  harness = createTestStore();
  ({ store, ingest } = harness);
});

afterEach(() => harness.close());

/**
 * Every resource is discovered on 06-01 and completed on 06-03. `region` is set
 * at creation and never moves, so only the create events carry
 * `engine_tags.region` in `changed`; the completions carry `status` alone.
 *
 * Truth: us-east-1 = 2 completions, eu-west-1 = 1.
 */
function seedFleet() {
  store.registerEngineDimensions(ENGINE, DIMENSIONS);
  const batch = (status: 'discovered' | 'completed') =>
    FLEET.map((entry) => ({
      resource_id: entry.id,
      resource_type: 'database',
      name: entry.id,
      status,
      region: entry.region,
    }));

  ingest('2026-06-01T10:00:00Z', batch('discovered'));
  ingest('2026-06-03T10:00:00Z', batch('completed'));
}

describe('transitions — counting a field named alongside another', () => {
  it('counts completions grouped by a static engine dimension', () => {
    seedFleet();
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Engine',
          'Resource',
          'Count',
          {
            GroupBy: 'region',
            Filter: { 'Resources/Platform:status': 'completed' },
            Mode: 'transitions',
          },
        ],
      ],
    };

    const [series] = store.getMetricData(widget);
    expect(byKey(series)).toEqual({ 'us-east-1': 2, 'eu-west-1': 1 });
  });

  it('counts completions when both dimensions are filters (no GroupBy)', () => {
    seedFleet();
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          {
            Filter: {
              status: 'completed',
              'Resources/Engine:region': 'us-east-1',
            },
            Mode: 'transitions',
          },
        ],
      ],
    };

    const [series] = store.getMetricData(widget);
    expect(series.data[0].value).toBe(2);
  });

  it('buckets completions grouped by a static engine dimension', () => {
    seedFleet();
    const widget: Widget = {
      view: 'timeSeries',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Engine',
          'Resource',
          'Count',
          {
            GroupBy: 'region',
            Filter: { 'Resources/Platform:status': 'completed' },
            Mode: 'transitions',
          },
        ],
      ],
    };

    const series = store.getMetricData(widget);
    const byRegion = Object.fromEntries(
      series.map((entry) => [entry.label, byKey(entry)]),
    );
    expect(byRegion['us-east-1']['2026-06-03']).toBe(2);
    expect(byRegion['eu-west-1']['2026-06-03']).toBe(1);
  });

  // Regression guard: the moving field sits in the GroupBy here, which already
  // works, and must keep working. Creates count as entering `discovered`.
  it('still counts status transitions when the GroupBy is the moving field', () => {
    seedFleet();
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Platform',
          'Resource',
          'Count',
          {
            GroupBy: 'status',
            Filter: { 'Resources/Engine:region': 'us-east-1' },
            Mode: 'transitions',
          },
        ],
      ],
    };

    const [series] = store.getMetricData(widget);
    expect(byKey(series)).toEqual({ discovered: 2, completed: 2 });
  });

  // Regression guard: occupancy never reads `changed`, so it must be untouched.
  it('leaves occupancy grouped by the same dimension unchanged', () => {
    seedFleet();
    const widget: Widget = {
      view: 'bar',
      scope: 'global',
      timeRange: RANGE,
      metrics: [
        [
          'Resources/Engine',
          'Resource',
          'Count',
          {
            GroupBy: 'region',
            Filter: { 'Resources/Platform:status': 'completed' },
            Mode: 'occupancy',
          },
        ],
      ],
    };

    const [series] = store.getMetricData(widget);
    expect(byKey(series)).toEqual({ 'us-east-1': 2, 'eu-west-1': 1 });
  });
});
