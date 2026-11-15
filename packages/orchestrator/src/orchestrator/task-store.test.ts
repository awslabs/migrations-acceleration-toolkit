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

describe('TaskStore.list', () => {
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

  it('returns an empty list when the directory does not exist', async () => {
    const missing = new TaskStore(join(dir, 'does-not-exist'));
    await expect(missing.list()).resolves.toEqual([]);
  });

  it('lists every created task', async () => {
    await create();
    await create();
    await create();

    const tasks = await store.list();

    expect(tasks).toHaveLength(3);
  });

  it('sorts newest first by startedAt', async () => {
    const first = await create();
    // startedAt has millisecond resolution, so separate the writes
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await create();

    const tasks = await store.list();

    expect(tasks.map((t) => t.token)).toEqual([second, first]);
  });

  it('filters by status, instanceId, migrationId and waveId', async () => {
    const target = await create({
      instanceId: 'inst-2',
      migrationId: 'mig-2',
      waveId: 'wave-2',
    });
    await create();
    await store.markCompleted(target);

    await expect(store.list({ status: 'completed' })).resolves.toMatchObject([
      { token: target },
    ]);
    await expect(store.list({ instanceId: 'inst-2' })).resolves.toMatchObject([
      { token: target },
    ]);
    await expect(store.list({ migrationId: 'mig-2' })).resolves.toMatchObject([
      { token: target },
    ]);
    await expect(store.list({ waveId: 'wave-2' })).resolves.toMatchObject([
      { token: target },
    ]);
    await expect(store.list({ status: 'failed' })).resolves.toEqual([]);
  });

  it('skips malformed and non-json files instead of throwing', async () => {
    const good = await create();
    await fs.writeFile(join(dir, 'broken.json'), '{ not json', 'utf-8');
    await fs.writeFile(join(dir, 'notes.txt'), 'ignored', 'utf-8');

    const tasks = await store.list();

    expect(tasks.map((t) => t.token)).toEqual([good]);
  });

  it('reads a directory larger than the concurrency limit without dropping tasks', async () => {
    // Guards the bounded-concurrency read path: more files than the internal
    // limit must still all be returned, exactly once each.
    const tokens = await Promise.all(
      Array.from({ length: 150 }, () => create()),
    );

    const tasks = await store.list();

    expect(tasks).toHaveLength(150);
    expect(new Set(tasks.map((t) => t.token))).toEqual(new Set(tokens));
  });
});
