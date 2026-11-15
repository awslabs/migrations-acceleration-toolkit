/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  failedLogRetry,
  type FailedLogRestores,
} from './log-restore-failures.js';

const MINUTE = 60_000;
const LOGS = [{ fileName: 'Sales_1.trn', uploadedAt: new Date(0) }];

const round = (caughtUpTo: string, taskId?: string) => ({
  databaseName: 'Sales',
  outcome: 'restoring' as const,
  caughtUpTo,
  ...(taskId
    ? {
        failedRestore: {
          fileName: 'Sales_1.trn',
          taskId,
          lifecycle: 'ERROR',
          taskInfo: 'Filemark on device is not aligned.',
        },
      }
    : {}),
});

describe('failedLogRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops once RDS has failed the same log of a database three times, counting each task once', () => {
    const failures: FailedLogRestores = new Map();
    const retry = (taskId?: string) =>
      failedLogRetry(failures, round('00:30', taskId), LOGS, 0).next;

    expect(retry('10')).toBe('restore');
    expect(retry('10')).toBe('restore');
    expect(retry()).toBe('restore');
    expect(retry('13')).toBe('restore');

    const stop = failedLogRetry(failures, round('00:30', '18'), LOGS, 0);
    expect(stop).toMatchObject({
      next: 'stop',
      reason: expect.stringContaining('Sales_1.trn'),
    });
    expect(stop).toMatchObject({ reason: expect.stringMatching(/\b18\b/) });
  });

  it('starts counting again once the database moves on', () => {
    const failures: FailedLogRestores = new Map();
    failedLogRetry(failures, round('00:30', '10'), LOGS, 0);
    failedLogRetry(failures, round('00:30', '13'), LOGS, 0);

    expect(failedLogRetry(failures, round('00:35', '20'), LOGS, 0).next).toBe(
      'restore',
    );
    expect(failedLogRetry(failures, round('00:35', '21'), LOGS, 0).next).toBe(
      'restore',
    );
  });

  it('waits to restore a failed log again until a new copy reaches S3, or for as long as it is told', () => {
    const failures: FailedLogRestores = new Map();
    const retry = (logs = LOGS) =>
      failedLogRetry(failures, round('00:30', '10'), logs, 5 * MINUTE);

    expect(retry()).toEqual({ next: 'wait', retryAt: Date.now() + 5 * MINUTE });
    expect(
      retry([{ fileName: 'Sales_1.trn', uploadedAt: new Date(MINUTE) }]).next,
    ).toBe('restore');
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    expect(retry().next).toBe('restore');
  });
});
