/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import type { IExecutionAsyncTaskState } from '../schema/execution-tasks.js';
import { getTasksDir } from './task-state-store.js';
import { oneAtATimePerKey } from '../utils/concurrency.js';

/** Marks the tasks this engine process runs, apart from those an outgoing engine still runs during a deploy. */
const BOOT_ID = randomUUID();
const HEARTBEAT_INTERVAL_MS = 30_000;
/** How long a task can go without a heartbeat before MAT runs it again. */
export const ABANDONED_AFTER_MS = 3 * HEARTBEAT_INTERVAL_MS;
const TOKEN_PATTERN =
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

type ReadTaskState = (token: string) => Promise<IExecutionAsyncTaskState>;

interface ITaskStateAccess {
  readonly readTaskState: ReadTaskState;
  readonly writeTaskState: (
    token: string,
    state: IExecutionAsyncTaskState,
  ) => Promise<void>;
}

const resumableTasks: Array<() => Promise<void>> = [];

export async function resumeExecutionAsyncTasks(): Promise<void> {
  for (const resume of resumableTasks) {
    await resume().catch((error) =>
      console.error('Could not resume async tasks after a restart:', error),
    );
  }
}

/** The task's state as this engine process starts running it. */
export function runningHere(
  initial: IExecutionAsyncTaskState,
): IExecutionAsyncTaskState {
  return {
    ...initial,
    status: 'running',
    ownerBootId: BOOT_ID,
    heartbeatAt: new Date().toISOString(),
  };
}

/**
 * Writes `state` one snapshot at a time while this engine process runs the
 * task: databases finishing side by side each update it, and a slower write
 * must never land over a newer one. Each write first checks that no other
 * engine process has taken the task: before the first, that it still has the
 * owner it had when this one started running it (`claimedFrom`); after that,
 * this one. Once another has, nothing more is written and `takenOver` aborts.
 */
export function persistWhileOwned(
  prefix: string,
  token: string,
  state: IExecutionAsyncTaskState,
  claimedFrom: string | undefined,
  { readTaskState, writeTaskState }: ITaskStateAccess,
  takenOver: AbortController,
): () => Promise<unknown> {
  const oneAtATime = oneAtATimePerKey();
  let owner = claimedFrom;
  return () => {
    const snapshot = { ...state };
    return oneAtATime(token, async () => {
      if (takenOver.signal.aborted) return;
      if ((await readTaskState(token)).ownerBootId !== owner) {
        console.warn(
          `[${prefix}] Task ${token} is now run by another engine process, so this one stops it.`,
        );
        takenOver.abort();
        return;
      }
      await writeTaskState(token, snapshot);
      owner = BOOT_ID;
    });
  };
}

/** Runs the task without waiting for it, logging what it did not handle itself. */
export function runInBackground(
  prefix: string,
  run: (token: string, state: IExecutionAsyncTaskState) => Promise<void>,
  token: string,
  state: IExecutionAsyncTaskState,
): void {
  run(token, state).catch((error) =>
    console.error(`[${prefix}] Task ${token} stopped on an error:`, error),
  );
}

/**
 * Records in `state`, every so often while it runs, that this engine process
 * still runs the task, until another one has taken it over. Returns what
 * stops it.
 */
export function startHeartbeat(
  prefix: string,
  token: string,
  state: IExecutionAsyncTaskState,
  persist: () => Promise<unknown>,
  takenOver: AbortSignal,
): () => void {
  const heartbeat = setInterval(() => {
    if (state.status !== 'running') return;
    state.heartbeatAt = new Date().toISOString();
    persist().catch((error) =>
      console.error(
        `[${prefix}] Could not record that task ${token} is still running:`,
        error,
      ),
    );
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();
  const stop = () => clearInterval(heartbeat);
  takenOver.addEventListener('abort', stop, { once: true });
  return stop;
}

/** Has `run` take up again, after an engine restart, the tasks of `prefix` left unfinished. */
export function registerForResume(
  prefix: string,
  readTaskState: ReadTaskState,
  run: (token: string, state: IExecutionAsyncTaskState) => Promise<void>,
): void {
  /**
   * Runs an unfinished task again once nothing has run it for a while. During
   * a deploy the outgoing engine shares the data folder and can still be
   * running it, so until then MAT checks again later. As on a retry, the
   * roster keeps the databases that had already succeeded from running again.
   */
  async function resumeOnceAbandoned(token: string): Promise<void> {
    let state: IExecutionAsyncTaskState;
    try {
      state = await readTaskState(token);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      console.error(
        `[${prefix}] Could not read task ${token} to resume it; checking again in ${ABANDONED_AFTER_MS / 1000} seconds:`,
        error,
      );
      checkAgainIn(token, ABANDONED_AFTER_MS);
      return;
    }
    if (!unfinished(state) || state.ownerBootId === BOOT_ID) return;
    const waitMs = timeUntilAbandonedMs(state);
    if (waitMs > 0) {
      console.log(
        `[${prefix}] Task ${token} is still running in another engine process; MAT runs it again if that stops for ${ABANDONED_AFTER_MS / 1000} seconds.`,
      );
      checkAgainIn(token, waitMs);
      return;
    }
    console.log(`[${prefix}] Resuming task ${token} after a restart`);
    runInBackground(prefix, run, token, state);
  }

  function checkAgainIn(token: string, delayMs: number): void {
    setTimeout(() => void resumeOnceAbandoned(token), delayMs).unref();
  }

  resumableTasks.push(async () => {
    for (const token of await taskTokens(prefix)) {
      await resumeOnceAbandoned(token);
    }
  });
}

async function taskTokens(prefix: string): Promise<string[]> {
  const taskFile = new RegExp(
    `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(${TOKEN_PATTERN})\\.json$`,
    'i',
  );
  const files = await fs.readdir(getTasksDir()).catch(() => []);
  return files.flatMap((file) => taskFile.exec(file)?.[1] ?? []);
}

function unfinished({ status }: IExecutionAsyncTaskState): boolean {
  return status === 'pending' || status === 'running';
}

/** How long until a task's owner counts as gone, from its last heartbeat. */
function timeUntilAbandonedMs({
  heartbeatAt,
  createdAt,
}: IExecutionAsyncTaskState): number {
  return (
    ABANDONED_AFTER_MS - (Date.now() - Date.parse(heartbeatAt ?? createdAt))
  );
}
