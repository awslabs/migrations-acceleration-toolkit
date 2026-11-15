/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { IExecutionAsyncTaskState } from '../schema/execution-tasks.js';
import { persistWhileOwned } from './execution-async-task-restart.js';

describe('persistWhileOwned', () => {
  const state = { status: 'running' } as IExecutionAsyncTaskState;

  // Two engine processes can find the same abandoned task at once.
  it('claims a task only while it still has the owner it was found with', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const written: IExecutionAsyncTaskState[] = [];
    const claim = async (ownerOnDisk: string) => {
      const takenOver = new AbortController();
      await persistWhileOwned(
        'it',
        'token',
        state,
        'stopped-engine',
        {
          readTaskState: async () => ({ ...state, ownerBootId: ownerOnDisk }),
          writeTaskState: async (_token, snapshot) => {
            written.push(snapshot);
          },
        },
        takenOver,
      )();
      return takenOver.signal.aborted;
    };

    expect(await claim('other-engine')).toBe(true);
    expect(written).toEqual([]);
    expect(await claim('stopped-engine')).toBe(false);
    expect(written).toHaveLength(1);
  });
});
