/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type BetterSqlite3 from 'better-sqlite3';
import type {
  Dimension,
  InventoryItem,
} from '../../schema/resource-registry.js';
import { openRegistryDatabase } from './db.js';
import {
  createDimensionIndex,
  dimensionIndexName,
  extractEngineTags,
  flattenDimensionKey,
  resolveDimensionPath,
} from './dimensions.js';

describe('flattenDimensionKey', () => {
  it('strips the leading $.', () => {
    expect(flattenDimensionKey('$.region')).toBe('region');
    expect(flattenDimensionKey('$.performance.cpu.p99')).toBe(
      'performance.cpu.p99',
    );
  });

  it('tolerates a missing prefix', () => {
    expect(flattenDimensionKey('region')).toBe('region');
  });
});

describe('resolveDimensionPath', () => {
  const item = {
    source_engine: 'oracle',
    storageAllocatedGb: 500,
    performance: { cpu: { p99: 87 } },
  };

  it('reads a top-level field', () => {
    expect(resolveDimensionPath(item, '$.source_engine')).toBe('oracle');
  });

  it('reads a nested field', () => {
    expect(resolveDimensionPath(item, '$.performance.cpu.p99')).toBe(87);
  });

  it('returns undefined for a missing path', () => {
    expect(
      resolveDimensionPath(item, '$.performance.memory.p99'),
    ).toBeUndefined();
    expect(resolveDimensionPath(item, '$.nope')).toBeUndefined();
  });
});

describe('extractEngineTags', () => {
  const dimensions: Dimension[] = [
    { key: '$.source_engine' },
    { key: '$.storageAllocatedGb', unit: 'GB' },
    { key: '$.performance.cpu.p99', unit: '%' },
    { key: '$.absent' },
  ];

  it('flattens declared dimensions and omits absent ones', () => {
    const item = {
      resource_id: 'db-007',
      resource_type: 'database',
      name: 'orders',
      status: 'assessed',
      source_engine: 'oracle',
      storageAllocatedGb: 500,
      performance: { cpu: { p99: 87 } },
    } as unknown as InventoryItem;

    expect(extractEngineTags(item, dimensions)).toEqual({
      source_engine: 'oracle',
      storageAllocatedGb: 500,
      'performance.cpu.p99': 87,
    });
  });
});

describe('dimensionIndexName', () => {
  it('derives a stable, identifier-safe index name per tag column', () => {
    expect(dimensionIndexName('engine_tags', 'region')).toBe(
      'ix_res_etag_region',
    );
    expect(dimensionIndexName('engine_tags', 'performance.cpu.p99')).toBe(
      'ix_res_etag_performance_cpu_p99',
    );
    expect(dimensionIndexName('user_tags', 'team')).toBe('ix_res_utag_team');
  });
});

describe('createDimensionIndex — SQL injection safety', () => {
  let db: BetterSqlite3.Database;

  beforeEach(() => {
    db = openRegistryDatabase(':memory:');
  });

  afterEach(() => db.close());

  // A user-tag key is attacker-controlled (it arrives from a widget metric or a
  // listDimensionValues call). A single quote must not be able to break out of
  // the JSON-path string literal and run a second statement via db.exec.
  it('does not execute injected SQL from a quote-bearing tag key', () => {
    const evilKey = `x'));DROP TABLE resources;--`;
    expect(() => createDimensionIndex(db, 'user_tags', evilKey)).not.toThrow();

    // The resources table must still exist (the DROP must not have run).
    const table = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='resources'`,
      )
      .get();
    expect(table).toEqual({ name: 'resources' });
  });

  it('creates a working index for a legitimate dotted key', () => {
    createDimensionIndex(db, 'engine_tags', 'performance.cpu.p99');
    const index = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND name=?`)
      .get('ix_res_etag_performance_cpu_p99');
    expect(index).toEqual({ name: 'ix_res_etag_performance_cpu_p99' });
  });
});
