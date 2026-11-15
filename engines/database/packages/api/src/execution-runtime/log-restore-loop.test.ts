/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import {
  MIGRATION_ID,
  sqlServer,
  useFakeSqlServers,
} from './sqlserver-fakes.test-support.js';
import { rosterEntity } from './wave-roster-store.test-support.js';

const { mockRestoreServerLogs } = vi.hoisted(() => ({
  mockRestoreServerLogs: vi.fn(),
}));

vi.mock('./log-restore.js', () => ({
  restoreServerLogs: mockRestoreServerLogs,
}));

import {
  clearLogRestores,
  loadLastLogRestorePasses,
  restoreLogsUntilStopped,
  stopRestoringLogs,
} from './log-restore-loop.js';

useFakeSqlServers();

beforeEach(async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  mockRestoreServerLogs
    .mockReset()
    .mockImplementation(
      async (_m: string, { dbIdentifier }: IInventoryRecord) => ({
        dbIdentifier,
        databases: [],
      }),
    );
  await sqlServer('sql1');
  await sqlServer('sql2');
});

function restoreLogs(
  dbIdentifier: string,
  waveId = 'wave-1',
  signal = new AbortController().signal,
) {
  return restoreLogsUntilStopped(
    MIGRATION_ID,
    { dbIdentifier } as IInventoryRecord,
    { waveId, signal, entity: rosterEntity(dbIdentifier) },
  );
}

const passesScheduled = (count: number) =>
  vi.waitFor(() => expect(vi.getTimerCount()).toBe(count), {
    timeout: 10_000,
  });

describe('restoreLogsUntilStopped', () => {
  it('stops at once for a database no log can be restored onto', async () => {
    mockRestoreServerLogs.mockResolvedValueOnce({
      dbIdentifier: 'sql2',
      databases: [
        {
          databaseName: 'Sales',
          outcome: 'failed',
          message: 'Sales is not on the target.',
          cannotContinue: true,
        },
      ],
    });

    await expect(restoreLogs('sql2')).rejects.toThrow(
      'Sales: Sales is not on the target.',
    );
  });

  // A pass's memory alone would never see RDS fail the same log again.
  it('remembers the logs RDS failed from one pass to the next', async () => {
    const run = restoreLogs('sql1');
    await passesScheduled(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await passesScheduled(1);

    const [first, second] = mockRestoreServerLogs.mock.calls;
    expect(second[3]).toBe(first[3]);
    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    await run;
  });

  it('restores as often as the server backs up its logs, carrying on after a failed pass, until the cutover stops it', async () => {
    const everyTwoMinutes = {
      dbIdentifier: 'sql1',
      logBackupIntervalMinutes: 2,
      databases: [],
    };
    mockRestoreServerLogs
      .mockRejectedValueOnce(new Error('connect ETIMEDOUT'))
      .mockResolvedValueOnce(everyTwoMinutes)
      .mockRejectedValueOnce(new Error('connect ETIMEDOUT'))
      .mockResolvedValue(everyTwoMinutes);

    const run = restoreLogs('sql1');
    await passesScheduled(1);
    expect(
      await loadLastLogRestorePasses(MIGRATION_ID, 'wave-1', ['sql1']),
    ).toEqual([expect.objectContaining({ failure: 'connect ETIMEDOUT' })]);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await passesScheduled(1);
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    await passesScheduled(1);
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(3);
    // That pass failed, and the next still comes at the server's interval.
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await passesScheduled(1);
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(4);

    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    await expect(run).resolves.toEqual({
      stoppedAt: expect.any(String),
      lastPass: expect.objectContaining({ finishedAt: expect.any(String) }),
    });
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(4);
  });

  it('leaves a failure in the pass the cutover stopped it in to Finish the restore', async () => {
    let endPass: (pass: unknown) => void = () => {};
    mockRestoreServerLogs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          endPass = resolve;
        }),
    );

    const run = restoreLogs('sql1');
    await vi.waitFor(() =>
      expect(mockRestoreServerLogs).toHaveBeenCalledTimes(1),
    );
    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    endPass({
      dbIdentifier: 'sql1',
      databases: [
        {
          databaseName: 'Sales',
          outcome: 'failed',
          message: 'RDS failed to restore Sales_1.trn 3 times in a row.',
          cannotContinue: true,
        },
      ],
    });

    await expect(run).resolves.toMatchObject({ stoppedAt: expect.any(String) });
  });

  it("reads the server's record again for each pass", async () => {
    const run = restoreLogs('sql1');
    await passesScheduled(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await sqlServer('sql1', { databases: ['Hr'] });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await passesScheduled(1);

    expect(
      mockRestoreServerLogs.mock.calls.map(
        ([, record]) => record.migrationDatabases,
      ),
    ).toEqual([['Sales'], ['Hr']]);
    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    await run;
  });

  it("stops every server's loop of the wave at the cutover, even one in the middle of a pass", async () => {
    let endPass: (pass: unknown) => void = () => {};
    mockRestoreServerLogs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          endPass = resolve;
        }),
    );

    const sql1 = restoreLogs('sql1');
    const sql2 = restoreLogs('sql2');
    await passesScheduled(1);
    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    endPass({ dbIdentifier: 'sql1', databases: [] });

    await expect(sql1).resolves.toMatchObject({
      stoppedAt: expect.any(String),
    });
    await expect(sql2).resolves.toMatchObject({
      stoppedAt: expect.any(String),
    });
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(2);
  });

  it("stops when its task stops it, as another server's log restores failed", async () => {
    const stop = new AbortController();
    const run = restoreLogs('sql1', 'wave-1', stop.signal);
    await passesScheduled(1);

    stop.abort();

    await expect(run).resolves.toMatchObject({ stoppedAt: expect.any(String) });
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(1);
  });

  it("restores the logs again in a wave run again, once its full restore has cleared the last run's", async () => {
    const firstRun = restoreLogs('sql1');
    await passesScheduled(1);
    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    await firstRun;

    await clearLogRestores(MIGRATION_ID, 'wave-1');
    expect(
      await loadLastLogRestorePasses(MIGRATION_ID, 'wave-1', ['sql1']),
    ).toEqual([]);
    const secondRun = restoreLogs('sql1');
    await passesScheduled(1);
    expect(mockRestoreServerLogs).toHaveBeenCalledTimes(2);

    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    await secondRun;
  });

  it('keeps the waves of one migration apart', async () => {
    const first = restoreLogs('sql1', 'wave-1');
    const second = restoreLogs('sql2', 'wave-2');
    await passesScheduled(2);

    await stopRestoringLogs(MIGRATION_ID, 'wave-1');
    await first;
    await passesScheduled(1);
    expect(
      await loadLastLogRestorePasses(MIGRATION_ID, 'wave-2', ['sql2']),
    ).toHaveLength(1);

    await stopRestoringLogs(MIGRATION_ID, 'wave-2');
    await second;
  });

  it('honours a stop made before this run, such as while the step waited on its retry page', async () => {
    await stopRestoringLogs(MIGRATION_ID, 'wave-1');

    await expect(restoreLogs('sql1')).resolves.toEqual({
      stoppedAt: expect.any(String),
    });
    expect(mockRestoreServerLogs).not.toHaveBeenCalled();
  });
});
