/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ResourceStatus } from '../../schema/resource-registry.js';
import {
  ENGINE,
  EXEC,
  createTestStore,
  type TestStore,
} from './test-support.js';

let harness: ReturnType<typeof createTestStore>;
let store: TestStore['store'];
let push: TestStore['push'];

beforeEach(() => {
  harness = createTestStore();
  ({ store, push } = harness);
});

afterEach(() => harness.close());

const ctx = (occurredAt: string) => ({
  source: 'platform' as const,
  engine_name: ENGINE,
  execution_id: EXEC,
  occurred_at: occurredAt,
});

describe('deleteResource idempotency', () => {
  it('is a no-op when the resource is already tombstoned', () => {
    push('2026-06-01T10:00:00Z', 'assessed', 'db-1');

    const first = store.deleteResource(ctx('2026-06-02T10:00:00Z'), 'db-1');
    expect(first).toBe(true);

    // A duplicate delete (retry / duplicate callback) must not append a second
    // event, bump updated_at, or advance last_seq.
    const rowAfterFirst = store.getRow(EXEC, ENGINE, 'db-1');
    const second = store.deleteResource(ctx('2026-06-03T10:00:00Z'), 'db-1');

    expect(second).toBe(false);

    const events = store.getEvents(EXEC, ENGINE, 'db-1');
    expect(
      events.filter((event) => event.type === 'deleteResource'),
    ).toHaveLength(1);

    const rowAfterSecond = store.getRow(EXEC, ENGINE, 'db-1');
    expect(rowAfterSecond?.updated_at).toBe(rowAfterFirst?.updated_at);
    expect(rowAfterSecond?.last_seq).toBe(rowAfterFirst?.last_seq);
    expect(rowAfterSecond?.deleted_at).toBe(rowAfterFirst?.deleted_at);
  });

  it('returns false when deleting a resource that never existed', () => {
    expect(store.deleteResource(ctx('2026-06-02T10:00:00Z'), 'ghost')).toBe(
      false,
    );
  });
});

describe('processInventory — authoritative replace', () => {
  const item = (id: string, status: ResourceStatus = 'assessed') => ({
    resource_id: id,
    resource_type: 'database',
    name: id,
    status,
  });

  const submit = (
    occurredAt: string,
    ids: string[],
    opts: { replace?: boolean } = {},
  ) =>
    store.processInventory({
      context: ctx(occurredAt),
      inventory: ids.map((id) => item(id)),
      replace: opts.replace,
    });

  const liveIds = () =>
    store
      .listResources({ executionId: EXEC, engineName: ENGINE })
      .map((row) => row.resource_id)
      .sort();

  it('tombstones resources absent from an authoritative resubmission', () => {
    submit('2026-06-01T10:00:00Z', ['db-A', 'db-B', 'db-C'], { replace: true });
    expect(liveIds()).toEqual(['db-A', 'db-B', 'db-C']);

    // A second authoritative submit drops db-B and db-C, adds db-X.
    submit('2026-06-02T10:00:00Z', ['db-A', 'db-X'], { replace: true });

    expect(liveIds()).toEqual(['db-A', 'db-X']);
    expect(store.getRow(EXEC, ENGINE, 'db-B')?.deleted_at).toBeTruthy();
  });

  it('revives a tombstoned resource when it returns in a later submit', () => {
    submit('2026-06-01T10:00:00Z', ['db-A', 'db-B'], { replace: true });
    submit('2026-06-02T10:00:00Z', ['db-A'], { replace: true });
    expect(liveIds()).toEqual(['db-A']);

    submit('2026-06-03T10:00:00Z', ['db-A', 'db-B'], { replace: true });
    expect(liveIds()).toEqual(['db-A', 'db-B']);
    expect(store.getRow(EXEC, ENGINE, 'db-B')?.deleted_at).toBeNull();
  });

  it('leaves absent resources untouched on an additive (default) submit', () => {
    submit('2026-06-01T10:00:00Z', ['db-A', 'db-B'], { replace: true });

    // Default (additive) push of only db-A must NOT drop db-B.
    submit('2026-06-02T10:00:00Z', ['db-A']);

    expect(liveIds()).toEqual(['db-A', 'db-B']);
  });

  it('only reconciles within the same execution + engine scope', () => {
    submit('2026-06-01T10:00:00Z', ['db-A', 'db-B'], { replace: true });
    // A different execution's resource must survive another execution's replace.
    store.processInventory({
      context: {
        source: 'engine',
        engine_name: ENGINE,
        execution_id: 'other-exec',
        occurred_at: '2026-06-01T10:00:00Z',
      },
      inventory: [item('db-Z')],
      replace: true,
    });

    submit('2026-06-02T10:00:00Z', ['db-A'], { replace: true });

    expect(liveIds()).toEqual(['db-A']);
    expect(
      store
        .listResources({ executionId: 'other-exec', engineName: ENGINE })
        .map((row) => row.resource_id),
    ).toEqual(['db-Z']);
  });
});
