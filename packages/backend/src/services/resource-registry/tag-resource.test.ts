/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ENGINE,
  EXEC,
  createTestStore,
  type TestStore,
} from './test-support.js';

let harness: ReturnType<typeof createTestStore>;
let store: TestStore['store'];
let ctx: TestStore['ctx'];

beforeEach(() => {
  harness = createTestStore();
  ({ store, ctx } = harness);
});

afterEach(() => harness.close());

function seed() {
  store.processInventory({
    context: ctx('2026-01-01T00:00:00.000Z'),
    inventory: [
      {
        resource_id: 'db-1',
        resource_type: 'database',
        name: 'orders',
        status: 'assessed',
        storageGb: 42,
      },
    ],
  });
}

function row(resourceId = 'db-1') {
  return store
    .listResources({ executionId: EXEC })
    .find((resource) => resource.resource_id === resourceId);
}

const tag = (at: string, tags: Record<string, unknown>, id = 'db-1') =>
  store.tagResource({ context: ctx(at), resource_id: id, tags });

const untag = (at: string, tagKeys: string[], id = 'db-1') =>
  store.untagResource({ context: ctx(at), resource_id: id, tag_keys: tagKeys });

describe('tagResource', () => {
  it('sets tags on an existing resource', () => {
    seed();
    expect(tag('2026-01-02T00:00:00.000Z', { team: 'data' })).toBe(true);
    expect(row()?.user_tags).toEqual({ team: 'data' });
  });

  it('upserts into the existing map rather than replacing it', () => {
    seed();
    tag('2026-01-02T00:00:00.000Z', { team: 'data', priority: 'high' });
    tag('2026-01-03T00:00:00.000Z', { team: 'platform' });
    expect(row()?.user_tags).toEqual({ team: 'platform', priority: 'high' });
  });

  // The race the AWS model exists to prevent: B's tag was added after A read the
  // resource, and is absent from A's write, but must not be destroyed by it.
  it('keeps a key added concurrently by another writer', () => {
    seed();
    tag('2026-01-02T00:00:00.000Z', { team: 'orders' }); // A's starting view
    tag('2026-01-03T00:00:00.000Z', { priority: 'high' }); // B adds a key
    tag('2026-01-04T00:00:00.000Z', { env: 'prod' }); // A saves its own edit
    expect(row()?.user_tags).toEqual({
      team: 'orders',
      priority: 'high',
      env: 'prod',
    });
  });

  it('leaves engine-owned tags untouched', () => {
    store.registerEngineDimensions(ENGINE, [
      { key: '$.storageGb', type: 'number', unit: 'GB' },
    ]);
    seed();
    tag('2026-01-02T00:00:00.000Z', { team: 'data' });
    expect(row()?.engine_tags).toEqual({ storageGb: 42 });
  });

  // The `false` return is NOT an error signal: it covers an unchanged write as
  // well as a missing resource, which is why the procedure reports it as
  // `updated` rather than raising NOT_FOUND.
  it('reports false for an unchanged write', () => {
    seed();
    tag('2026-01-02T00:00:00.000Z', { team: 'data' });
    expect(tag('2026-01-03T00:00:00.000Z', { team: 'data' })).toBe(false);
    expect(row()?.user_tags).toEqual({ team: 'data' });
  });

  it('reports false for a resource that does not exist', () => {
    seed();
    expect(tag('2026-01-02T00:00:00.000Z', { team: 'data' }, 'nope')).toBe(
      false,
    );
  });

  it('surfaces a new tag key as a Resources/User dimension', () => {
    seed();
    tag('2026-01-02T00:00:00.000Z', { owner: 'platform' });
    expect(
      store
        .listDimensions()
        .filter((d) => d.namespace === 'Resources/User')
        .map((d) => d.key),
    ).toEqual(['owner']);
  });
});

describe('untagResource', () => {
  it('removes only the keys it names', () => {
    seed();
    tag('2026-01-02T00:00:00.000Z', { team: 'data', priority: 'high' });
    expect(untag('2026-01-03T00:00:00.000Z', ['priority'])).toBe(true);
    expect(row()?.user_tags).toEqual({ team: 'data' });
  });

  it('reports false when none of the keys were present', () => {
    seed();
    tag('2026-01-02T00:00:00.000Z', { team: 'data' });
    expect(untag('2026-01-03T00:00:00.000Z', ['nope'])).toBe(false);
    expect(row()?.user_tags).toEqual({ team: 'data' });
  });

  it('reports false for a resource that does not exist', () => {
    seed();
    expect(untag('2026-01-02T00:00:00.000Z', ['team'], 'nope')).toBe(false);
  });
});
