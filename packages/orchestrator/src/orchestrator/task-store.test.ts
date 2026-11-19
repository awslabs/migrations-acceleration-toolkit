/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TaskStore, mapWithConcurrency } from './task-store.js';

describe('mapWithConcurrency', () => {
  it('preserves input order regardless of completion order', async () => {
    const out = await mapWithConcurrency([30, 5, 20, 1], 4, async (ms) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return ms;
    });

    expect(out).toEqual([30, 5, 20, 1]);
  });

  it('never exceeds the concurrency limit', async () => {
    let inFlight = 0;
    let peak = 0;

    await mapWithConcurrency(
      Array.from({ length: 40 }, (_, i) => i),
      6,
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        inFlight -= 1;
      },
    );

    expect(peak).toBeLessThanOrEqual(6);
  });

  it('surfaces the first error but only after every worker has drained', async () => {
    // A worker that threw would reject Promise.all on the first failure while
    // its siblings were still awaiting, leaving them running unobserved. Every
    // item must be attempted, and the error must still reach the caller.
    const attempted: number[] = [];

    await expect(
      mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (n) => {
        attempted.push(n);
        await new Promise((resolve) => setTimeout(resolve, 2));
        if (n === 1) throw new Error('boom');
        return n;
      }),
    ).rejects.toThrow('boom');

    expect(attempted.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('handles an empty input list', async () => {
    await expect(mapWithConcurrency([], 8, async () => 1)).resolves.toEqual([]);
  });
});

describe('TaskStore', () => {
  let dir: string;
  let store: TaskStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'task-store-'));
    store = new TaskStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const create = (overrides: Record<string, unknown> = {}) =>
    store.create({
      name: 'Review Migration Plan',
      type: 'user',
      instanceId: 'inst-1',
      migrationId: 'mig-1',
      taskDefinitionName: 'mat-core:review',
      engineName: 'mat-core',
      ...overrides,
    });

  // The token index is keyed by directory, so a "restart" is a new directory
  // holding the same files.
  const copyToFreshDir = async (source: string) => {
    const target = await fs.mkdtemp(join(tmpdir(), 'task-store-restart-'));
    await fs.cp(source, target, { recursive: true });
    return target;
  };

  it('stores each task under its migration', async () => {
    const token = await create({ migrationId: 'mig-7' });

    await expect(
      fs.readFile(join(dir, 'mig-7', `${token}.json`), 'utf-8'),
    ).resolves.toContain('"migrationId": "mig-7"');
  });

  it('refuses a task without a migration', async () => {
    await expect(create({ migrationId: undefined })).rejects.toThrow(
      'migrationId',
    );
  });

  it('finds a task by token alone', async () => {
    const token = await create({ migrationId: 'mig-7' });
    await store.markCompleted(token);

    await expect(store.get(token)).resolves.toMatchObject({
      token,
      migrationId: 'mig-7',
      status: 'completed',
    });
    await expect(store.get('unknown')).resolves.toBeNull();
  });

  it('finds tasks written before the store was first used', async () => {
    const token = await create();

    const restarted = new TaskStore(await copyToFreshDir(dir));

    await expect(restarted.get(token)).resolves.toMatchObject({ token });
    await expect(
      restarted.list({ migrationId: 'mig-1' }),
    ).resolves.toHaveLength(1);
  });

  it('sees a task created through another store on the same directory', async () => {
    const other = new TaskStore(dir);
    await other.list();

    const token = await create();

    await expect(other.get(token)).resolves.toMatchObject({ token });
  });

  it('finds a task written by another process after the map was built', async () => {
    const token = await create({ migrationId: 'mig-1' });
    await store.list();
    // Simulate a second backend writing into the same directory.
    const foreign = JSON.parse(
      await fs.readFile(join(dir, 'mig-1', `${token}.json`), 'utf-8'),
    );
    foreign.token = 'written-elsewhere';
    await fs.writeFile(
      join(dir, 'mig-1', 'written-elsewhere.json'),
      JSON.stringify(foreign),
    );

    await expect(store.get('written-elsewhere')).resolves.toMatchObject({
      token: 'written-elsewhere',
    });
    await expect(store.get('still-unknown')).resolves.toBeNull();
  });

  it('ignores directories that are not migrations', async () => {
    const token = await create();
    await fs.mkdir(join(dir, 'orphans backup 2026'));
    await fs.writeFile(join(dir, 'orphans backup 2026', 'x.json'), '{}');

    await expect(store.list()).resolves.toMatchObject([{ token }]);
  });

  it('returns an empty list when the directory does not exist', async () => {
    const missing = new TaskStore(join(dir, 'does-not-exist'));
    await expect(missing.list()).resolves.toEqual([]);
    await expect(missing.list({ migrationId: 'mig-1' })).resolves.toEqual([]);
  });

  it('lists one migration without touching the others', async () => {
    await create({ migrationId: 'mig-1' });
    await create({ migrationId: 'mig-1' });
    await create({ migrationId: 'mig-2' });
    // An unreadable file in another migration must not affect this listing.
    await fs.writeFile(join(dir, 'mig-2', 'broken.json'), '{ not json');

    const tasks = await store.list({ migrationId: 'mig-1' });

    expect(tasks).toHaveLength(2);
    expect(tasks.every((t) => t.migrationId === 'mig-1')).toBe(true);
  });

  it('lists every migration when no migration is given', async () => {
    await create({ migrationId: 'mig-1' });
    await create({ migrationId: 'mig-2' });
    await create({ migrationId: 'mig-3' });

    await expect(store.list()).resolves.toHaveLength(3);
  });

  it('sorts newest first by startedAt', async () => {
    const first = await create();
    // startedAt has millisecond resolution, so separate the writes
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await create();

    const tasks = await store.list();

    expect(tasks.map((t) => t.token)).toEqual([second, first]);
  });

  it('filters by status, instanceId and waveId', async () => {
    const target = await create({ instanceId: 'inst-2', waveId: 'wave-2' });
    await create();
    await store.markCompleted(target);

    await expect(store.list({ status: 'completed' })).resolves.toMatchObject([
      { token: target },
    ]);
    await expect(store.list({ instanceId: 'inst-2' })).resolves.toMatchObject([
      { token: target },
    ]);
    await expect(store.list({ waveId: 'wave-2' })).resolves.toMatchObject([
      { token: target },
    ]);
    await expect(store.list({ status: 'failed' })).resolves.toEqual([]);
  });

  it('skips malformed and non-json files instead of throwing', async () => {
    const good = await create();
    await fs.writeFile(join(dir, 'mig-1', 'broken.json'), '{ not json');
    await fs.writeFile(join(dir, 'mig-1', 'notes.txt'), 'ignored');
    await fs.writeFile(join(dir, 'stray.json'), '{}');

    const tasks = await store.list();

    expect(tasks.map((t) => t.token)).toEqual([good]);
  });

  it("deletes a migration's tasks and leaves the others alone", async () => {
    const gone = await create({ migrationId: 'mig-1' });
    await create({ migrationId: 'mig-1' });
    const kept = await create({ migrationId: 'mig-2' });
    const other = new TaskStore(dir);
    await other.list();

    await expect(store.deleteByMigration('mig-1')).resolves.toBe(2);

    await expect(store.get(gone)).resolves.toBeNull();
    await expect(other.get(gone)).resolves.toBeNull();
    await expect(store.list({ migrationId: 'mig-1' })).resolves.toEqual([]);
    await expect(store.get(kept)).resolves.toMatchObject({ token: kept });
    await expect(fs.stat(join(dir, 'mig-1'))).rejects.toThrow();
  });

  it('refuses an id that could point outside a migration directory', async () => {
    await create();

    for (const bad of ['', '..', '../', '/', 'mig 1', 'a/b']) {
      await expect(store.deleteByMigration(bad)).rejects.toThrow('Invalid');
      await expect(store.list({ migrationId: bad })).rejects.toThrow('Invalid');
    }
    await expect(store.list()).resolves.toHaveLength(1);
  });

  it('deleting an unknown migration removes nothing', async () => {
    await create();

    await expect(store.deleteByMigration('never-existed')).resolves.toBe(0);
    await expect(store.list()).resolves.toHaveLength(1);
  });

  it('reads a migration larger than the concurrency limit without dropping tasks', async () => {
    const tokens = await Promise.all(
      Array.from({ length: 150 }, () => create()),
    );

    const tasks = await store.list({ migrationId: 'mig-1' });

    expect(tasks).toHaveLength(150);
    expect(new Set(tasks.map((t) => t.token))).toEqual(new Set(tokens));
  });
});
