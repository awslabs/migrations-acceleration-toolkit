/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { ResourceRow } from '../../schema/resource-registry.js';
import {
  compareEventOrder,
  computeChanged,
  projectRow,
  stateFromRow,
  type ProjectionInput,
  type ResourceState,
} from './projection.js';

function state(overrides: Partial<ResourceState> = {}): ResourceState {
  return {
    name: 'orders-primary',
    description: null,
    resource_type: 'database',
    status: 'assessed',
    wave_id: null,
    engine_tags: {},
    user_tags: {},
    ...overrides,
  };
}

function row(overrides: Partial<ResourceRow> = {}): ResourceRow {
  return {
    resource_id: 'db-007',
    execution_id: 'mig-42',
    engine_name: 'engine-database',
    name: 'orders-primary',
    description: null,
    resource_type: 'database',
    status: 'assessed',
    wave_id: null,
    engine_tags: {},
    user_tags: {},
    deleted_at: null,
    created_at: '2026-06-18T10:00:00Z',
    updated_at: '2026-06-18T10:00:00Z',
    last_seq: 1,
    ...overrides,
  };
}

function input(overrides: Partial<ProjectionInput> = {}): ProjectionInput {
  return {
    type: 'updateResource',
    seq: 2,
    occurred_at: '2026-06-18T10:05:00Z',
    resource_id: 'db-007',
    engine_name: 'engine-database',
    execution_id: 'mig-42',
    state: state(),
    ...overrides,
  };
}

describe('computeChanged', () => {
  it('lists every scalar field that differs from the empty baseline on create', () => {
    const changed = computeChanged(
      null,
      state({ name: 'x', resource_type: 'database', status: 'assessed' }),
    );
    expect(changed).toContain('name');
    expect(changed).toContain('resource_type');
    expect(changed).toContain('status');
    // description/wave_id stayed null → not listed
    expect(changed).not.toContain('description');
    expect(changed).not.toContain('wave_id');
  });

  it('records tag changes per key with the map prefix', () => {
    const changed = computeChanged(
      null,
      state({
        engine_tags: { sourceEngine: 'oracle', storageAllocatedGb: 500 },
        user_tags: { priority: 'high' },
      }),
    );
    expect(changed).toContain('engine_tags.sourceEngine');
    expect(changed).toContain('engine_tags.storageAllocatedGb');
    expect(changed).toContain('user_tags.priority');
  });

  it('returns empty when nothing moved', () => {
    expect(computeChanged(state(), state())).toEqual([]);
  });

  it('detects a single scalar transition', () => {
    expect(
      computeChanged(
        state({ status: 'assessed' }),
        state({ status: 'in_progress' }),
      ),
    ).toEqual(['status']);
  });

  it('detects a removed tag key', () => {
    const changed = computeChanged(
      state({ user_tags: { priority: 'high', team: 'payments' } }),
      state({ user_tags: { priority: 'high' } }),
    );
    expect(changed).toEqual(['user_tags.team']);
  });
});

describe('compareEventOrder', () => {
  it('orders by occurred_at first', () => {
    expect(
      compareEventOrder(
        { occurred_at: '2026-06-18T10:00:00Z', seq: 9 },
        { occurred_at: '2026-06-18T10:05:00Z', seq: 1 },
      ),
    ).toBeLessThan(0);
  });

  it('breaks ties by seq', () => {
    expect(
      compareEventOrder(
        { occurred_at: '2026-06-18T10:00:00Z', seq: 5 },
        { occurred_at: '2026-06-18T10:00:00Z', seq: 3 },
      ),
    ).toBeGreaterThan(0);
  });
});

describe('projectRow', () => {
  it('creates a fresh row, stamping created_at from the event', () => {
    const { apply, row: next } = projectRow(
      null,
      input({
        type: 'createResource',
        seq: 1,
        occurred_at: '2026-06-18T10:00:00Z',
      }),
    );
    expect(apply).toBe(true);
    expect(next?.created_at).toBe('2026-06-18T10:00:00Z');
    expect(next?.last_seq).toBe(1);
    expect(next?.deleted_at).toBeNull();
  });

  it('preserves created_at across updates', () => {
    const current = row({
      created_at: '2026-06-18T10:00:00Z',
      updated_at: '2026-06-18T10:00:00Z',
      last_seq: 1,
    });
    const { row: next } = projectRow(
      current,
      input({ seq: 2, occurred_at: '2026-06-18T10:05:00Z' }),
    );
    expect(next?.created_at).toBe('2026-06-18T10:00:00Z');
    expect(next?.updated_at).toBe('2026-06-18T10:05:00Z');
    expect(next?.last_seq).toBe(2);
  });

  it('skips a stale event (older occurred_at)', () => {
    const current = row({ updated_at: '2026-06-18T10:10:00Z', last_seq: 5 });
    const { apply, row: next } = projectRow(
      current,
      input({ seq: 6, occurred_at: '2026-06-18T10:05:00Z' }),
    );
    expect(apply).toBe(false);
    expect(next).toBe(current);
  });

  it('skips a stale event (same occurred_at, lower seq)', () => {
    const current = row({ updated_at: '2026-06-18T10:05:00Z', last_seq: 5 });
    const { apply } = projectRow(
      current,
      input({ seq: 4, occurred_at: '2026-06-18T10:05:00Z' }),
    );
    expect(apply).toBe(false);
  });

  it('tombstones on delete and is a no-op when the resource is unknown', () => {
    const unknown = projectRow(null, input({ type: 'deleteResource', seq: 1 }));
    expect(unknown.apply).toBe(false);
    expect(unknown.row).toBeNull();

    const current = row({ updated_at: '2026-06-18T10:00:00Z', last_seq: 1 });
    const { apply, row: next } = projectRow(
      current,
      input({
        type: 'deleteResource',
        seq: 2,
        occurred_at: '2026-06-18T10:10:00Z',
      }),
    );
    expect(apply).toBe(true);
    expect(next?.deleted_at).toBe('2026-06-18T10:10:00Z');
  });

  it('clears a tombstone on re-create', () => {
    const deleted = row({
      deleted_at: '2026-06-18T10:10:00Z',
      updated_at: '2026-06-18T10:10:00Z',
      last_seq: 2,
    });
    const { row: next } = projectRow(
      deleted,
      input({
        type: 'createResource',
        seq: 3,
        occurred_at: '2026-06-18T10:20:00Z',
      }),
    );
    expect(next?.deleted_at).toBeNull();
  });
});

describe('stateFromRow', () => {
  it('round-trips the projected state fields', () => {
    const r = row({
      engine_tags: { region: 'us-east-1' },
      user_tags: { team: 'payments' },
    });
    expect(stateFromRow(r)).toEqual({
      name: r.name,
      description: r.description,
      resource_type: r.resource_type,
      status: r.status,
      wave_id: r.wave_id,
      engine_tags: { region: 'us-east-1' },
      user_tags: { team: 'payments' },
    });
  });
});
