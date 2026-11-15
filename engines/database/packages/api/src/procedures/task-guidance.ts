/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { publicProcedure } from '../init.js';
import { GetExecutionUserTaskGuidanceOutputSchema } from '../schema/execution-tasks.js';
import { TaskTokenInputSchema } from '../schema/task.js';

/** A task's page: fixed, or built from the task's state. */
export type TaskGuidance<TState> =
  | string
  | ((state: TState | undefined) => Promise<string>);

/** The page `guidance` gives for `state`. */
export async function pageOf<TState>(
  guidance: TaskGuidance<TState>,
  state: TState | undefined,
): Promise<string> {
  return typeof guidance === 'string' ? guidance : guidance(state);
}

/**
 * `getGuidance` for an execution task. It does not need the task's state to
 * exist: guidance built from the state gets `undefined` instead, as a task that
 * failed before it could write its state is just when an operator needs its
 * page.
 */
export function makeGuidanceProcedure<TState>(
  guidance: TaskGuidance<TState>,
  readTaskState: (token: string) => Promise<TState>,
) {
  return publicProcedure
    .input(TaskTokenInputSchema)
    .output(GetExecutionUserTaskGuidanceOutputSchema)
    .query(async (opts) => ({
      markdown: await pageOf(
        guidance,
        await readTaskState(opts.input.token).catch(() => undefined),
      ),
    }));
}
