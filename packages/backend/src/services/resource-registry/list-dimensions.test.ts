/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_DIMENSIONS } from '../../schema/metrics.js';
import { createTestStore, type TestStore } from './test-support.js';

let harness: ReturnType<typeof createTestStore>;
let db: TestStore['db'];
let store: TestStore['store'];

beforeEach(() => {
  harness = createTestStore();
  ({ db, store } = harness);
});

afterEach(() => harness.close());

describe('listDimensions', () => {
  it('always returns the Platform columns', () => {
    const platform = store
      .listDimensions()
      .filter((d) => d.namespace === 'Resources/Platform')
      .map((d) => d.key);
    expect(platform).toEqual([...PLATFORM_DIMENSIONS]);
  });

  it('marks an engine dimension numeric from its declared type, not its unit', () => {
    store.registerEngineDimensions('engine-database', [
      { key: '$.storageGb', type: 'number', unit: 'GB' },
      { key: '$.tableCount', type: 'number' },
      { key: '$.region', type: 'string' },
    ]);
    const engine = store
      .listDimensions()
      .filter((d) => d.namespace === 'Resources/Engine');
    expect(engine).toEqual([
      {
        namespace: 'Resources/Engine',
        key: 'storageGb',
        unit: 'GB',
        numeric: true,
      },
      {
        namespace: 'Resources/Engine',
        key: 'tableCount',
        unit: undefined,
        numeric: true,
      },
      {
        namespace: 'Resources/Engine',
        key: 'region',
        unit: undefined,
        numeric: false,
      },
    ]);
  });

  it('flattens dotted dimension keys and dedupes across engines', () => {
    store.registerEngineDimensions('engine-a', [
      { key: '$.region', type: 'string' },
    ]);
    store.registerEngineDimensions('engine-b', [
      { key: '$.region', type: 'string' },
    ]);
    const regions = store
      .listDimensions()
      .filter((d) => d.namespace === 'Resources/Engine' && d.key === 'region');
    expect(regions).toHaveLength(1);
  });

  it('discovers User dimensions from user tags present on resources', () => {
    const context = {
      source: 'engine' as const,
      engine_name: 'engine-database',
      execution_id: 'mig-1',
      occurred_at: '2026-06-24T10:00:00Z',
    };
    store.processInventory({
      context,
      inventory: [
        {
          resource_id: 'db-1',
          resource_type: 'database',
          name: 'a',
          status: 'completed',
        },
      ],
    });
    store.tagResource({
      context,
      resource_id: 'db-1',
      tags: { team: 'data', priority: 'high' },
    });

    const user = store
      .listDimensions()
      .filter((d) => d.namespace === 'Resources/User')
      .map((d) => d.key);
    expect(user).toEqual(['priority', 'team']);
  });
});

describe('listDimensionValues', () => {
  function seed() {
    store.registerEngineDimensions('engine-database', [
      { key: '$.region', type: 'string' },
    ]);
    store.processInventory({
      context: {
        source: 'engine',
        engine_name: 'engine-database',
        execution_id: 'mig-1',
        occurred_at: '2026-06-24T10:00:00Z',
      },
      inventory: [
        {
          resource_id: 'db-1',
          resource_type: 'database',
          name: 'a',
          status: 'completed',
          region: 'us-east-1',
        },
        {
          resource_id: 'db-2',
          resource_type: 'database',
          name: 'b',
          status: 'completed',
          region: 'eu-west-1',
        },
        {
          resource_id: 'db-3',
          resource_type: 'database',
          name: 'c',
          status: 'assessed',
          region: 'us-east-1',
        },
      ],
    });
  }

  it('returns distinct sorted values of a Platform column', () => {
    seed();
    expect(store.listDimensionValues('status')).toEqual({
      values: ['assessed', 'completed'],
      truncated: false,
    });
  });

  it('returns distinct values of an Engine tag', () => {
    seed();
    expect(store.listDimensionValues('Resources/Engine:region')).toEqual({
      values: ['eu-west-1', 'us-east-1'],
      truncated: false,
    });
  });

  it('flags truncation when more values exist than the limit', () => {
    seed();
    const result = store.listDimensionValues('status', 1);
    expect(result.values).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  it('rejects an unknown Platform dimension', () => {
    expect(() => store.listDimensionValues('not_a_column')).toThrow(
      /Unknown Platform dimension/,
    );
  });
});

describe('index-on-read for user tags', () => {
  function userTagIndexes(): string[] {
    return (
      db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ix_res_utag_%'`,
        )
        .all() as { name: string }[]
    ).map((r) => r.name);
  }

  it('creates a user_tags index the first time a metric queries the key', () => {
    expect(userTagIndexes()).toEqual([]);
    store.getMetricData({
      view: 'bar',
      scope: 'global',
      metrics: [['Resources/User', 'Resource', 'Count', { GroupBy: 'team' }]],
    });
    expect(userTagIndexes()).toContain('ix_res_utag_team');
  });

  it('indexes an explicitly prefixed user tag on a value lookup', () => {
    store.listDimensionValues('Resources/User:priority');
    expect(userTagIndexes()).toContain('ix_res_utag_priority');
  });
});
