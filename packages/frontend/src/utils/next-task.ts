/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Where to go when the task you were working finishes.
 *
 * The task page follows a workflow: complete one task and the next one in the same wave
 * opens by itself, so a person working a migration is carried along without going back to
 * a list. That is worth keeping — but it used to carry everyone to the next task whether or
 * not it was theirs to work, and the page then had nothing to render.
 *
 * The signal is the task's **token**. The platform withholds it from a caller who may not
 * run that task (it is the capability the engine accepts — see the engine gateway), so a
 * task arriving with no token is one this person cannot work, and its "page" would be a
 * refusal at best. It was worse than that: the token *is* the route parameter, so following
 * a token-less task navigated to `/tasks/undefined` and the page read "task undefined".
 */

/** What the decision needs to know about a task. The API returns more; this is the part used. */
export interface FollowableTask {
  /** Absent when the caller may not run this task. */
  readonly token?: string;
  readonly status: string;
  readonly waveId?: string;
  readonly startedAt: string;
  readonly name?: string;
  /** `sync` tasks are the engine's own bookkeeping, run inline with no page to work. */
  readonly type?: string;
}

/**
 * `task` — follow it. `myTasks` — something started, but not for this person, so send them
 * to their own list rather than into a page they cannot use. `stay` — nothing has started
 * yet, so remain on the finished task where its outcome is readable.
 */
export type FollowTarget =
  | { readonly kind: 'task'; readonly token: string; readonly name?: string }
  | { readonly kind: 'myTasks'; readonly blockedBy?: string }
  | { readonly kind: 'stay' };

export function nextTaskTarget(
  tasks: readonly FollowableTask[] | undefined,
  current: {
    readonly token: string;
    readonly waveId?: string;
    /** Tokens of tasks this page has already navigated away from. Parallel tasks finishing
     * together each still list the other as started for a while. */
    readonly left?: ReadonlySet<string>;
  },
): FollowTarget {
  const candidates = (tasks ?? [])
    .filter((task) => {
      if (
        task.status !== 'started' ||
        task.token === current.token ||
        (task.token && current.left?.has(task.token))
      ) {
        return false;
      }
      // A sync task (a wave's roster count before a gateway, for one) is the workflow's
      // own step: nobody works it and its page shows nothing, so following one left the
      // user stranded there with no way on (after "Review the results and decide on
      // cutover"). Passing it over leaves them on the finished task until the next task
      // a person works has started, which this is re-run for.
      if (task.type === 'sync') return false;
      // A wave's work stays within that wave: finishing a task in wave 2 should not pull
      // the user into wave 3, nor back into the assessment.
      if (current.waveId && task.waveId !== current.waveId) return false;
      return true;
    })
    .sort(
      (a, b) =>
        new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
    );

  if (candidates.length === 0) return { kind: 'stay' };

  // Prefer a task this person can actually work. With several started at once — a wave
  // that fans out — passing over one that is closed to them and following one that is not
  // is both more useful and what they would have done by hand.
  const followable = candidates.find((task) => task.token);
  if (followable?.token) {
    return { kind: 'task', token: followable.token, name: followable.name };
  }

  return { kind: 'myTasks', blockedBy: candidates[0].name };
}
