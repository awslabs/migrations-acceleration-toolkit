/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DashboardStore } from './dashboard-store.js';
import type { Dashboard } from '../schema/metrics.js';

const WIDGET = {
  title: 'Resources by status',
  view: 'bar' as const,
  metrics: [['Resources/Platform', 'Resource', 'Count', { GroupBy: 'status' }]],
} as Dashboard['widgets'][number];

function dashboard(overrides: Partial<Dashboard> = {}): Dashboard {
  return {
    name: 'My dashboard',
    scope: 'global',
    widgets: [WIDGET],
    ...overrides,
  };
}

describe('DashboardStore', () => {
  let dir: string;
  let store: DashboardStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'dashboard-store-'));
    store = new DashboardStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('assigns an id on create and persists the dashboard', async () => {
    const saved = await store.save(dashboard());

    expect(saved.id).toBeTruthy();
    expect(saved.name).toBe('My dashboard');

    const listed = await store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(saved.id);
  });

  it('updates in place when the id is present (no duplicate)', async () => {
    const saved = await store.save(dashboard());
    const updated = await store.save({ ...saved, name: 'Renamed' });

    expect(updated.id).toBe(saved.id);

    const listed = await store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].name).toBe('Renamed');
  });

  it('keeps distinct dashboards separate', async () => {
    const a = await store.save(dashboard({ name: 'A' }));
    const b = await store.save(dashboard({ name: 'B' }));

    expect(a.id).not.toBe(b.id);
    const names = (await store.list()).map((d) => d.name).sort();
    expect(names).toEqual(['A', 'B']);
  });

  it('returns an empty list when nothing has been saved', async () => {
    expect(await store.list()).toEqual([]);
  });

  it('deletes by id and reports whether a row was removed', async () => {
    const { id } = await store.save(dashboard());
    const savedId = id as string;

    expect(await store.delete(savedId)).toBe(true);
    expect(await store.list()).toEqual([]);
    expect(await store.delete(savedId)).toBe(false);
  });

  it('ignores non-json files when listing', async () => {
    await store.save(dashboard());
    await fs.writeFile(join(dir, 'notes.txt'), 'not a dashboard');

    expect(await store.list()).toHaveLength(1);
  });

  it('skips a schema-invalid dashboard instead of failing the whole list', async () => {
    const valid = await store.save(dashboard());
    // A stale-format dashboard (old flat namespace) parses as JSON but fails the
    // schema — it must be dropped, not abort the list and hide the valid one.
    await fs.writeFile(
      join(dir, 'stale.json'),
      JSON.stringify({
        name: 'stale',
        scope: 'global',
        widgets: [
          { view: 'bar', metrics: [['Platform', 'Resource', 'Count']] },
        ],
      }),
    );

    const listed = await store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(valid.id);
  });

  it('skips a corrupt-json file instead of throwing', async () => {
    await store.save(dashboard());
    await fs.writeFile(join(dir, 'corrupt.json'), '{ not valid json');

    expect(await store.list()).toHaveLength(1);
  });

  it('sanitizes the id so it cannot escape the store directory', async () => {
    await store.save(dashboard({ id: '../escape' }));

    const files = await fs.readdir(dir);
    expect(files).toEqual(['escape.json']);
  });
});
