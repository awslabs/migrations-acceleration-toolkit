/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { promises as fs } from 'fs';
import { join } from 'path';
import { writeJsonFile } from '../execution-runtime/json-file.js';
import { oneAtATimePerKey } from '../utils/concurrency.js';

// Read at call time (not module load) so tests can point DATA_DIR at a temp dir.
export function getTasksDir(): string {
  return join(process.env.DATA_DIR || '/data', 'tasks');
}

export interface TaskStateStore<TState> {
  ensureTasksDir(): Promise<void>;
  getTaskFilePath(token: string): string;
  getTaskDir(token: string): string;
  readTaskState(token: string): Promise<TState>;
  writeTaskState(token: string, state: TState): Promise<void>;
  /**
   * Read-modify-write, serialized against other updates for the same token, so
   * a mutation cannot revert fields another caller changed concurrently.
   * Throwing from `mutate` aborts the write.
   */
  updateTaskState(
    token: string,
    mutate: (state: TState) => TState | void,
  ): Promise<TState>;
}

/**
 * File-backed persistence for a family of user tasks, keyed by token. Each task
 * type passes its own `prefix` so state files never collide (e.g. `discovery`
 * yields `discovery-<token>.json`). `readTaskState` throws when the file is
 * missing; callers map that to a TRPC NOT_FOUND.
 */
export function createTaskStateStore<TState>(
  prefix: string,
): TaskStateStore<TState> {
  const sanitizeToken = (token: string) => token.replace(/[^a-zA-Z0-9-_]/g, '');
  const getTaskFilePath = (token: string) =>
    join(getTasksDir(), `${prefix}-${sanitizeToken(token)}.json`);
  const getTaskDir = (token: string) =>
    join(getTasksDir(), `${prefix}-${sanitizeToken(token)}`);

  const readTaskState = async (token: string): Promise<TState> => {
    const content = await fs.readFile(getTaskFilePath(token), 'utf-8');
    return JSON.parse(content) as TState;
  };

  // Whole files only: an engine replacing this one during a deploy may read
  // the state while this one writes it.
  const writeTaskState = (token: string, state: TState): Promise<void> =>
    writeJsonFile(getTaskFilePath(token), state);

  // Within this engine, one change to a token's state at a time.
  const inTurn = oneAtATimePerKey();

  return {
    async ensureTasksDir() {
      await fs.mkdir(getTasksDir(), { recursive: true });
    },
    getTaskFilePath,
    getTaskDir,
    readTaskState,
    writeTaskState,
    updateTaskState(token, mutate) {
      return inTurn(getTaskFilePath(token), async () => {
        const state = await readTaskState(token);
        const next = mutate(state) ?? state;
        await writeTaskState(token, next);
        return next;
      });
    },
  };
}
