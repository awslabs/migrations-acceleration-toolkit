/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { sleep } from '../utils/sleep.js';
import {
  FINISHED_LIFECYCLES,
  type IRestoreTask,
  unfinishedTaskMessage,
} from './native-restore-tsql-templates.js';
import { POLL_INTERVAL_MS, pollWindowHours } from './poll-window.js';

interface IRdsTaskWait {
  /** Such as "restore", in "RDS restore task 12". */
  readonly kind: string;
  /** The task, once RDS has started it. */
  readonly find: () => Promise<IRestoreTask | undefined>;
  readonly report: (task: IRestoreTask | undefined) => void;
  /** At the attempt that found the task still unfinished, or not started. */
  readonly givesUp: (
    attempt: number,
    task: IRestoreTask | undefined,
  ) => boolean;
  /** Why MAT stopped waiting when RDS never started the task. */
  readonly notStarted: string;
}

/** Polls the RDS task until it ends, and throws once MAT gives up on it. */
export async function waitForRdsTask({
  kind,
  find,
  report,
  givesUp,
  notStarted,
}: IRdsTaskWait): Promise<IRestoreTask> {
  for (let attempt = 1; ; attempt++) {
    const task = await find();
    report(task);
    if (task && FINISHED_LIFECYCLES.has(task.lifecycle)) return task;
    if (givesUp(attempt, task)) {
      const hours = pollWindowHours(attempt);
      throw new Error(
        task
          ? unfinishedTaskMessage(
              `RDS ${kind} task ${task.taskId} was still ${task.lifecycle}`,
              hours,
            )
          : `${notStarted} after ${hours}h. Retry this step to ask RDS again.`,
      );
    }
    await sleep(POLL_INTERVAL_MS);
  }
}
