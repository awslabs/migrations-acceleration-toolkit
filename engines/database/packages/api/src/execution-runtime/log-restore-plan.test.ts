/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { utcTime } from '../utils/time.js';
import type { RestoreLifecycle } from './native-restore-tsql-templates.js';
import {
  planLogRestores,
  type ILogFile,
  type ILogRestoreAttempt,
  type ILogRestoreState,
} from './log-restore-plan.js';

const NOW = new Date('2026-10-23T03:00:00Z');

function log(minute: number, firstLsn: number): ILogFile {
  const at = `2026-10-23T02:${minute}:00.000Z`;
  return {
    fileName: `Sales_2026102302${minute}00000_${firstLsn}.trn`,
    takenAt: at,
    firstLsn: BigInt(firstLsn),
    final: false,
    sizeBytes: 1,
    uploadedAt: new Date(Date.parse(at) + 60_000),
  };
}

function attempt(
  file: ILogFile,
  taskId: number,
  lifecycle: RestoreLifecycle,
  taskInfo = '',
): ILogRestoreAttempt {
  return {
    fileName: file.fileName,
    taskId: String(taskId),
    lifecycle,
    taskInfo,
  };
}

function plan(
  state: Partial<ILogRestoreState> & Pick<ILogRestoreState, 'logs'>,
) {
  return planLogRestores({
    databaseName: 'Sales',
    redoStartLsn: 350n,
    attempts: [],
    now: NOW,
    logBackupIntervalMinutes: 5,
    ...state,
  });
}

const files = (logs: ILogFile[]) => logs.map((file) => file.fileName);

describe('planLogRestores', () => {
  const [l1, l2, l3, l4] = [
    log(45, 320),
    log(50, 376),
    log(55, 416),
    log(58, 440),
  ];

  it('starts with the log that holds where the full backup ended, and queues the rest in LSN order', () => {
    const { result, restore } = plan({ logs: [l3, l1, l2] });

    expect(files(restore)).toEqual(files([l1, l2, l3]));
    expect(result).toEqual({
      databaseName: 'Sales',
      outcome: 'restoring',
      queued: files([l1, l2, l3]),
    });
  });

  it('carries on from the last log restored, leaving the queued ones alone', () => {
    const { result, restore } = plan({
      redoStartLsn: 376n,
      logs: [l1, l2, l3, l4],
      attempts: [attempt(l2, 3, 'IN_PROGRESS'), attempt(l1, 2, 'SUCCESS')],
    });

    expect(files(restore)).toEqual(files([l3, l4]));
    expect(result).toMatchObject({
      outcome: 'restoring',
      caughtUpTo: l1.takenAt,
      queued: files([l2, l3, l4]),
    });
  });

  // On a start over, the last run's logs are still in S3, and the first log
  // after the new full backup may not be yet.
  it('waits for the next log when RDS refuses the latest one as ending too early', () => {
    const early = log(40, 280);
    const { result, restore } = plan({
      logs: [early],
      attempts: [
        attempt(
          early,
          2,
          'ERROR',
          'The log in this backup set terminates at LSN 300, which is too early to apply to the database.',
        ),
      ],
    });

    expect(restore).toEqual([]);
    expect(result).toMatchObject({
      outcome: 'waiting',
      message: expect.stringContaining(`LSN 350: ${early.fileName}`),
    });
  });

  it('is caught up after restoring a log backup with nothing in it, which leaves the database where that log starts', () => {
    const { result, restore } = plan({
      redoStartLsn: 376n,
      logs: [l1, l2],
      attempts: [attempt(l2, 3, 'SUCCESS'), attempt(l1, 2, 'SUCCESS')],
    });

    expect(restore).toEqual([]);
    expect(result).toMatchObject({
      outcome: 'caught-up',
      caughtUpTo: l2.takenAt,
    });
  });

  it('keeps waiting for a log that has not reached S3, and says what to do if it never will', () => {
    const state = {
      redoStartLsn: 376n,
      logs: [l1, l3],
      attempts: [attempt(l1, 2, 'SUCCESS')],
    };

    expect(
      plan({ ...state, now: new Date(l3.uploadedAt.getTime() + 60_000) })
        .result,
    ).toMatchObject({
      outcome: 'waiting',
      message: expect.stringMatching(/LSN 376\.$/),
    });
    const late = plan({
      ...state,
      now: new Date(l3.uploadedAt.getTime() + 25 * 60_000),
    }).result;
    expect(late.outcome).toBe('waiting');
    expect(late.message).toContain(l3.fileName);
    expect(late.message).toMatch(/\b25\b/);
  });

  it("tries a log RDS failed to restore again on its own, with RDS's reason", () => {
    const { result, restore } = plan({
      redoStartLsn: 376n,
      logs: [l1, l2, l3],
      attempts: [
        attempt(l3, 4, 'ERROR', 'too recent'),
        attempt(l2, 3, 'ERROR', 'The file is incorrectly formed.'),
        attempt(l1, 2, 'SUCCESS'),
      ],
    });

    expect(files(restore)).toEqual(files([l2]));
    expect(result.failedRestore).toEqual({
      fileName: l2.fileName,
      taskId: '3',
      lifecycle: 'ERROR',
      taskInfo: 'The file is incorrectly formed.',
    });
  });

  it('queues as usual a log that failed only because RDS tried it before the one ahead of it', () => {
    const { restore, warnings } = plan({
      redoStartLsn: 416n,
      logs: [l1, l2, l3],
      attempts: [
        attempt(l2, 5, 'SUCCESS'),
        attempt(l3, 4, 'ERROR', 'too recent'),
        attempt(l2, 3, 'ERROR', 'The file is incorrectly formed.'),
        attempt(l1, 2, 'SUCCESS'),
      ],
      now: new Date(Date.parse(l3.takenAt) + 60_000),
    });

    expect(files(restore)).toEqual(files([l3]));
    expect(warnings).toEqual([]);
  });

  it('takes the newest of two logs that start at the same LSN', () => {
    const retried = log(51, 376);

    expect(
      files(plan({ redoStartLsn: 376n, logs: [l2, retried] }).restore),
    ).toEqual(files([retried]));
  });

  it('warns when no new log has reached S3 for two intervals, however long ago the last was taken', () => {
    const uploadedLate = {
      ...l1,
      uploadedAt: new Date(NOW.getTime() - 60_000),
    };

    expect(plan({ logs: [uploadedLate] }).warnings).toEqual([]);
    expect(plan({ logs: [l1] }).warnings).toEqual([
      expect.stringContaining(`since ${utcTime(l1.uploadedAt)}`),
    ]);
  });
});
