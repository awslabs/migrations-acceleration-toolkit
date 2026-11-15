/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type BetterSqlite3 from 'better-sqlite3';
import type {
  EventContext,
  InventoryItem,
  ResourceStatus,
} from '../../schema/resource-registry.js';
import type { MetricSeries } from '../../schema/metrics.js';
import { openRegistryDatabase } from './db.js';
import { ResourceRegistryStore } from './resource-registry-store.js';

export const ENGINE = 'engine-database';
export const EXEC = 'mig-1';

export interface TestStore {
  db: BetterSqlite3.Database;
  store: ResourceRegistryStore;
  /** An event context for the default engine/execution at `occurredAt`. */
  ctx: (occurredAt: string, execution_id?: string) => EventContext;
  /** Process one inventory batch under the default engine/execution. */
  ingest: (occurredAt: string, inventory: InventoryItem[]) => void;
  /**
   * Process a single resource's status at a point in time. `id` defaults to
   * `db-1` for timelines that walk one resource through statuses.
   */
  push: (occurredAt: string, status: ResourceStatus, id?: string) => void;
}

// A fresh in-memory registry per test, closed by the returned `close`. Callers
// wire it into beforeEach/afterEach; the helpers cover the two shapes the suites
// need — a full inventory batch (`ingest`) and a one-resource status (`push`).
export function createTestStore(): TestStore & { close: () => void } {
  const db = openRegistryDatabase(':memory:');
  const store = new ResourceRegistryStore(db);

  const ctx = (occurredAt: string, execution_id = EXEC): EventContext => ({
    source: 'engine',
    engine_name: ENGINE,
    execution_id,
    occurred_at: occurredAt,
  });

  const ingest = (occurredAt: string, inventory: InventoryItem[]) =>
    store.processInventory({ context: ctx(occurredAt), inventory });

  const push = (occurredAt: string, status: ResourceStatus, id = 'db-1') =>
    ingest(occurredAt, [
      { resource_id: id, resource_type: 'database', name: id, status },
    ]);

  return { db, store, ctx, ingest, push, close: () => db.close() };
}

/** Index a series' data by its group-key tuple (joined) → value. */
export function byKey(series: {
  data: { keys: string[]; value: number }[];
}): Record<string, number> {
  return Object.fromEntries(
    series.data.map((datum) => [datum.keys.join(','), datum.value]),
  );
}

/** Index each series in a set by its label, then by key/bucket → value. */
export function byLabel(
  series: MetricSeries[],
): Record<string, Record<string, number>> {
  return Object.fromEntries(series.map((line) => [line.label, byKey(line)]));
}
