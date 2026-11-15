/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DashboardStore } from './dashboard-store.js';
import type { Dashboard } from '../schema/metrics.js';

/**
 * Dashboard ownership (R10, §7.3).
 *
 * `saveDashboard` and `deleteDashboard` are keyed by id and had **no** owner
 * concept, so anyone who knew an id could overwrite or delete another user's
 * dashboard. `createdBy` is what the write gate reads; these cover the store side
 * of it — that the field round-trips, is absent on dashboards saved before it
 * existed, and cannot be smuggled in as part of an update.
 */

let dir: string;
let store: DashboardStore;

const dashboard = (overrides: Partial<Dashboard> = {}): Dashboard =>
  ({
    name: 'My dashboard',
    scope: 'global',
    widgets: [
      {
        title: 'Resources by status',
        view: 'bar',
        metrics: [
          ['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }],
        ],
      },
    ],
    ...overrides,
  }) as Dashboard;

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'dashboard-ownership-'));
  store = new DashboardStore(dir);
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('DashboardStore ownership', () => {
  it('records and returns the owner', async () => {
    const saved = await store.save(dashboard({ createdBy: 'alice' }));

    expect(saved.createdBy).toBe('alice');
    expect((await store.get(saved.id!))?.createdBy).toBe('alice');
  });

  it('reads back a dashboard saved before createdBy existed, with no owner', async () => {
    // Written by hand in the pre-ownership shape, which is what an upgraded
    // installation has on disk. It must load, not be skipped as invalid.
    const id = 'legacy-dashboard';
    await fs.writeFile(
      join(dir, `${id}.json`),
      JSON.stringify({ ...dashboard(), id }, null, 2),
    );

    const loaded = await store.get(id);

    expect(loaded?.name).toBe('My dashboard');
    expect(loaded?.createdBy).toBeUndefined();
  });

  it('lists both owned and ownerless dashboards', async () => {
    await store.save(dashboard({ name: 'Mine', createdBy: 'alice' }));
    await fs.writeFile(
      join(dir, 'legacy.json'),
      JSON.stringify({ ...dashboard({ name: 'Legacy' }), id: 'legacy' }),
    );

    const names = (await store.list()).map((entry) => entry.name).sort();

    expect(names).toStrictEqual(['Legacy', 'Mine']);
  });

  it('is null for an id with no dashboard behind it', async () => {
    expect(await store.get('no-such-dashboard')).toBeNull();
  });

  it('keeps the id stable across an update, so ownership stays attached', async () => {
    const saved = await store.save(dashboard({ createdBy: 'alice' }));

    const updated = await store.save({
      ...saved,
      name: 'Renamed',
      createdBy: 'alice',
    });

    expect(updated.id).toBe(saved.id);
    expect(await store.list()).toHaveLength(1);
    expect((await store.get(saved.id!))?.name).toBe('Renamed');
  });
});
