/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { type FollowableTask, nextTaskTarget } from './next-task';

/**
 * Following the workflow from one task to the next, and the permission that decides whether
 * there is anything to follow.
 *
 * The reported bug: after completing "Discover inventory" the page navigated to the next
 * started task, "Review inventory", which the user had no permission to work — and since the
 * token is the route parameter and a withheld token is `undefined`, the page read
 * "task undefined".
 */

const CURRENT = 'current-token';

function task(overrides: Partial<FollowableTask> = {}): FollowableTask {
  return {
    token: 'next-token',
    status: 'started',
    startedAt: '2026-09-27T10:00:00.000Z',
    name: 'Review inventory',
    ...overrides,
  };
}

describe('nextTaskTarget', () => {
  it('passes over a sync task, which no one works', () => {
    const target = nextTaskTarget(
      [
        task({
          token: 'roster-token',
          type: 'sync',
          name: 'Check whether any database goes back to export again (R4)',
          startedAt: '2026-09-27T10:00:05.000Z',
        }),
        task({
          token: 'f2-token',
          type: 'user',
          name: 'Bring the target database online (F2)',
        }),
      ],
      { token: CURRENT },
    );

    expect(target).toEqual({
      kind: 'task',
      token: 'f2-token',
      name: 'Bring the target database online (F2)',
    });
  });

  it('stays put while only a sync task has started', () => {
    const target = nextTaskTarget(
      [task({ token: 'roster-token', type: 'sync' })],
      { token: CURRENT },
    );

    expect(target).toEqual({ kind: 'stay' });
  });

  it('follows the next started task when the caller may work it', () => {
    const target = nextTaskTarget([task({ token: 'next-token' })], {
      token: CURRENT,
    });

    expect(target).toEqual({
      kind: 'task',
      token: 'next-token',
      name: 'Review inventory',
    });
  });

  it('sends the caller to My Tasks when the next task is not theirs to work', () => {
    // No token means the platform withheld the capability, so there is no page to open —
    // this is the case that used to navigate to `/tasks/undefined`.
    const target = nextTaskTarget([task({ token: undefined })], {
      token: CURRENT,
    });

    expect(target).toEqual({ kind: 'myTasks', blockedBy: 'Review inventory' });
  });

  it('never returns a target without a token', () => {
    // The route parameter is the token: a target carrying none is the actual defect, so it
    // is worth asserting as a property rather than only case by case.
    for (const tasks of [
      [task({ token: undefined })],
      [task({ token: '' })],
      [task({ token: undefined }), task({ token: undefined })],
    ]) {
      const target = nextTaskTarget(tasks, { token: CURRENT });
      expect(target.kind, JSON.stringify(tasks)).not.toBe('task');
    }
  });

  it('stays on the finished task when nothing else has started', () => {
    const target = nextTaskTarget(
      [
        task({ token: 'done', status: 'completed' }),
        task({ token: 'waiting', status: 'pending' }),
      ],
      { token: CURRENT },
    );

    expect(target).toEqual({ kind: 'stay' });
  });

  it('ignores the task the caller is already on', () => {
    const target = nextTaskTarget([task({ token: CURRENT })], {
      token: CURRENT,
    });

    expect(target).toEqual({ kind: 'stay' });
  });

  it('follows the most recently started task', () => {
    const target = nextTaskTarget(
      [
        task({ token: 'older', startedAt: '2026-09-27T09:00:00.000Z' }),
        task({ token: 'newer', startedAt: '2026-09-27T11:00:00.000Z' }),
      ],
      { token: CURRENT },
    );

    expect(target).toMatchObject({ kind: 'task', token: 'newer' });
  });

  it('passes over a task it may not work in favour of one it may', () => {
    // A wave that fans out can start several tasks at once. Skipping the closed one is both
    // more useful than stopping and what the user would have done from the list by hand.
    const target = nextTaskTarget(
      [
        task({ token: undefined, startedAt: '2026-09-27T11:00:00.000Z' }),
        task({ token: 'mine', startedAt: '2026-09-27T10:00:00.000Z' }),
      ],
      { token: CURRENT },
    );

    expect(target).toMatchObject({ kind: 'task', token: 'mine' });
  });

  it('stays within the wave the finished task belonged to', () => {
    const target = nextTaskTarget(
      [task({ token: 'other-wave', waveId: 'wave-3' })],
      { token: CURRENT, waveId: 'wave-2' },
    );

    expect(target).toEqual({ kind: 'stay' });
  });

  it('follows a task in the same wave', () => {
    const target = nextTaskTarget(
      [task({ token: 'same-wave', waveId: 'wave-2' })],
      { token: CURRENT, waveId: 'wave-2' },
    );

    expect(target).toMatchObject({ kind: 'task', token: 'same-wave' });
  });

  it('treats a caller outside any wave as following the assessment', () => {
    // No waveId on the finished task means the assessment phase, where tasks carry none
    // either; the old filter only narrowed when the current task had one.
    const target = nextTaskTarget([task({ token: 'assessment-next' })], {
      token: CURRENT,
    });

    expect(target).toMatchObject({ kind: 'task', token: 'assessment-next' });
  });

  it('does not go back to a task the page has already left', () => {
    expect(
      nextTaskTarget([task({ token: 'other-token' })], {
        token: CURRENT,
        left: new Set(['other-token']),
      }),
    ).toEqual({ kind: 'stay' });
  });

  it('stays when there are no tasks at all, or the list has not arrived', () => {
    expect(nextTaskTarget([], { token: CURRENT })).toEqual({ kind: 'stay' });
    expect(nextTaskTarget(undefined, { token: CURRENT })).toEqual({
      kind: 'stay',
    });
  });
});
