/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { createTaskStateStore, getTasksDir } from './task-state-store.js';

interface DemoState {
  migrationId: string;
  status: string;
  progress?: number;
  edited?: boolean;
}

let tmpDir: string;
let originalDataDir: string | undefined;

beforeEach(async () => {
  tmpDir = join(tmpdir(), 'mat-db-test-' + randomUUID());
  originalDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = tmpDir;
});

afterEach(async () => {
  if (originalDataDir !== undefined) {
    process.env.DATA_DIR = originalDataDir;
  } else {
    delete process.env.DATA_DIR;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('createTaskStateStore', () => {
  it('round-trips state through the file for a token', async () => {
    const store = createTaskStateStore<DemoState>('discovery');
    await store.ensureTasksDir();
    const state: DemoState = { migrationId: 'mig-1', status: 'pending' };

    await store.writeTaskState('tok-1', state);

    expect(await store.readTaskState('tok-1')).toEqual(state);
  });

  it('names the file by prefix and token under the tasks dir', () => {
    const store = createTaskStateStore('discovery');
    expect(store.getTaskFilePath('tok-1')).toBe(
      join(getTasksDir(), 'discovery-tok-1.json'),
    );
    expect(store.getTaskDir('tok-1')).toBe(
      join(getTasksDir(), 'discovery-tok-1'),
    );
  });

  it('isolates stores that share a token but differ by prefix', async () => {
    const discovery = createTaskStateStore<DemoState>('discovery');
    const assessment = createTaskStateStore<DemoState>('assessment');
    await discovery.ensureTasksDir();

    await discovery.writeTaskState('shared', {
      migrationId: 'from-discovery',
      status: 'pending',
    });
    await assessment.writeTaskState('shared', {
      migrationId: 'from-assessment',
      status: 'ready',
    });

    expect((await discovery.readTaskState('shared')).migrationId).toBe(
      'from-discovery',
    );
    expect((await assessment.readTaskState('shared')).migrationId).toBe(
      'from-assessment',
    );
  });

  it('strips path/traversal characters from the token so it cannot escape the dir', async () => {
    const store = createTaskStateStore<DemoState>('discovery');
    await store.ensureTasksDir();

    // The sanitized token drops '/', '.', etc., keeping the file inside tasks/.
    const evilToken = '../../etc/passwd';
    const path = store.getTaskFilePath(evilToken);
    expect(path).toBe(join(getTasksDir(), 'discovery-etcpasswd.json'));

    await store.writeTaskState(evilToken, {
      migrationId: 'm',
      status: 'pending',
    });
    const entries = await fs.readdir(getTasksDir());
    expect(entries).toEqual(['discovery-etcpasswd.json']);
  });

  it('collapses tokens that differ only in stripped characters', () => {
    const store = createTaskStateStore('discovery');
    expect(store.getTaskFilePath('a.b/c')).toBe(store.getTaskFilePath('abc'));
  });

  it('throws when reading a token that was never written', async () => {
    const store = createTaskStateStore<DemoState>('discovery');
    await store.ensureTasksDir();
    await expect(store.readTaskState('missing')).rejects.toThrow();
  });
});

describe('updateTaskState', () => {
  let store: ReturnType<typeof createTaskStateStore<DemoState>>;

  beforeEach(async () => {
    store = createTaskStateStore<DemoState>('review-assessment');
    await store.ensureTasksDir();
    await store.writeTaskState('tok', {
      migrationId: 'mig-1',
      status: 'generating_report',
      progress: 0,
      edited: false,
    });
  });

  it('persists an in-place mutation and returns the persisted state', async () => {
    const returned = await store.updateTaskState('tok', (state) => {
      state.progress = 42;
    });

    expect(returned.progress).toBe(42);
    expect(await store.readTaskState('tok')).toEqual(returned);
  });

  it('persists a replacement state returned by the mutator', async () => {
    const replacement: DemoState = { migrationId: 'mig-2', status: 'ready' };

    const returned = await store.updateTaskState('tok', () => replacement);

    expect(returned).toEqual(replacement);
    expect(await store.readTaskState('tok')).toEqual(replacement);
  });

  it('keeps fields the mutator does not touch', async () => {
    await store.updateTaskState('tok', (state) => {
      state.status = 'ready';
    });

    const state = await store.readTaskState('tok');
    expect(state.migrationId).toBe('mig-1');
    expect(state.edited).toBe(false);
  });

  it('applies concurrent mutations to disjoint fields without either being lost', async () => {
    await Promise.all([
      store.updateTaskState('tok', (state) => {
        state.progress = 99;
      }),
      store.updateTaskState('tok', (state) => {
        state.edited = true;
      }),
    ]);

    const state = await store.readTaskState('tok');
    expect(state.progress).toBe(99);
    expect(state.edited).toBe(true);
  });

  it('serializes mutations so each one observes the previous result', async () => {
    const observed: number[] = [];
    const increment = () =>
      store.updateTaskState('tok', (state) => {
        observed.push(state.progress ?? 0);
        state.progress = (state.progress ?? 0) + 1;
      });

    await Promise.all([increment(), increment(), increment()]);

    expect(observed).toEqual([0, 1, 2]);
    expect((await store.readTaskState('tok')).progress).toBe(3);
  });

  it('does not revert a field written between a slow mutator being queued and running', async () => {
    const slowUpdate = store.updateTaskState('tok', (state) => {
      state.status = 'ready';
    });
    await store.updateTaskState('tok', (state) => {
      state.edited = true;
    });
    await slowUpdate;

    const state = await store.readTaskState('tok');
    expect(state.status).toBe('ready');
    expect(state.edited).toBe(true);
  });

  it('aborts the write when the mutator throws, leaving state untouched', async () => {
    await expect(
      store.updateTaskState('tok', () => {
        throw new Error('precondition failed');
      }),
    ).rejects.toThrow('precondition failed');

    expect((await store.readTaskState('tok')).status).toBe('generating_report');
  });

  it('still runs queued mutations after an earlier one throws', async () => {
    const failing = store.updateTaskState('tok', () => {
      throw new Error('nope');
    });
    const following = store.updateTaskState('tok', (state) => {
      state.progress = 7;
    });

    await expect(failing).rejects.toThrow('nope');
    await following;
    expect((await store.readTaskState('tok')).progress).toBe(7);
  });

  it('rejects when the token has no state file', async () => {
    await expect(
      store.updateTaskState('missing', (state) => {
        state.progress = 1;
      }),
    ).rejects.toThrow();
  });

  it('does not serialize across different tokens', async () => {
    await store.writeTaskState('other', {
      migrationId: 'mig-2',
      status: 'ready',
      progress: 0,
    });

    await Promise.all([
      store.updateTaskState('tok', (state) => {
        state.progress = 1;
      }),
      store.updateTaskState('other', (state) => {
        state.progress = 2;
      }),
    ]);

    expect((await store.readTaskState('tok')).progress).toBe(1);
    expect((await store.readTaskState('other')).progress).toBe(2);
  });
});
