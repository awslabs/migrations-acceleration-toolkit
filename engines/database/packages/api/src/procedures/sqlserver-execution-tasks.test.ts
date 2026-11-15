/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IRosterEntity } from '../schema/wave-roster.js';
import {
  sqlServerFinishMigration,
  sqlServerFinishRestore,
  sqlServerManualFinalLogBackup,
  sqlServerManualFullBackup,
  sqlServerRestore,
} from './sqlserver-execution-tasks.js';
import { writeInventoryRevision } from './inventory-io.test-support.js';
import {
  startTask,
  taskCaller,
  useTaskTestEnv,
} from './task-state-store.test-support.js';
import { stopRestoringLogs } from '../execution-runtime/log-restore-loop.js';
import { loadBackupRequest } from '../execution-runtime/backup-request-store.js';
import {
  rosterEntity,
  saveWaveRoster,
} from '../execution-runtime/wave-roster-store.test-support.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
const WAVE_ID = 'wave-1';
const env = useTaskTestEnv();

beforeEach(async () => {
  await writeInventoryRevision(MIGRATION_ID, [
    {
      dbIdentifier: 'sql1',
      sourceEngine: 'sqlserver',
      recMigrationStrategy: 'native-backup-restore-dms',
    },
    {
      dbIdentifier: 'Sql_2',
      sourceEngine: 'sqlserver',
      recMigrationStrategy: 'native-backup-restore',
    },
  ] as IInventoryRecord[]);
});

async function runTask(task: typeof sqlServerRestore) {
  const calls = env.fetch.mock.calls.length;
  await startTask(taskCaller({ init: task.init }), MIGRATION_ID, {
    waveId: WAVE_ID,
    entityIds: ['sql1'],
  });
  await vi.waitFor(() =>
    expect(env.fetch.mock.calls.length).toBeGreaterThan(calls),
  );
}

const waveFile = (...parts: string[]) =>
  join(env.dataDir, 'migrations', MIGRATION_ID, 'waves', WAVE_ID, ...parts);

async function lastRunLeft(file: string) {
  await fs.mkdir(join(file, '..'), { recursive: true });
  await fs.writeFile(file, '{}');
}

describe('sqlServerRestore', () => {
  it("starts with neither the last run's log restore stop nor its progress", async () => {
    await stopRestoringLogs(MIGRATION_ID, WAVE_ID);
    await lastRunLeft(waveFile('progress', 'full-restore.json'));

    await runTask(sqlServerRestore);

    await expect(
      fs.access(waveFile('log-restores', 'stop.json')),
    ).rejects.toThrow();
    await expect(
      fs.access(waveFile('progress', 'full-restore.json')),
    ).rejects.toThrow();
  });
});

describe('sqlServerFinishRestore', () => {
  it("starts without the last run's progress", async () => {
    await lastRunLeft(waveFile('progress', 'finish-restore.json'));

    await runTask(sqlServerFinishRestore);

    await expect(
      fs.access(waveFile('progress', 'finish-restore.json')),
    ).rejects.toThrow();
  });
});

describe('sqlServerManualFullBackup', () => {
  it('has the restore wait for the full backups taken from when you are asked for them', async () => {
    const askedAt = Date.now();
    await saveWaveRoster(MIGRATION_ID, WAVE_ID, [
      rosterEntity('Sql_2', {
        path: 'you-back-up',
        succeeded: ['sql-server-check-servers'],
      }),
    ]);

    await startTask(
      taskCaller({ init: sqlServerManualFullBackup.init }),
      MIGRATION_ID,
      { waveId: WAVE_ID, entityIds: ['Sql_2'] },
    );

    expect(
      (
        await loadBackupRequest(MIGRATION_ID, 'sql-2', 'full-backups')
      )?.getTime(),
    ).toBeGreaterThanOrEqual(askedAt);
  });
});

describe('sqlServerManualFinalLogBackup', () => {
  const logsRestored = rosterEntity('Sql_2', {
    path: 'you-back-up',
    succeeded: [
      'sql-server-check-servers',
      'sql-server-restore',
      'sql-server-restore-logs',
    ],
  });

  async function askFor(entity: IRosterEntity) {
    await saveWaveRoster(MIGRATION_ID, WAVE_ID, [entity]);
    await startTask(
      taskCaller({ init: sqlServerManualFinalLogBackup.init }),
      MIGRATION_ID,
      { waveId: WAVE_ID, entityIds: ['Sql_2'] },
    );
    return (
      await loadBackupRequest(MIGRATION_ID, 'sql-2', 'final-log-backups')
    )?.getTime();
  }

  // On a run again, a server whose restore finished keeps the final log it
  // ended at.
  it('has the restore end at a final log backup taken from when you are asked for it, but only on a server still to finish', async () => {
    const finished = rosterEntity('Sql_2', {
      ...logsRestored,
      succeeded: ['sql-server-finish-restore'],
    });
    expect(await askFor(finished)).toBeUndefined();

    const askedAt = Date.now();
    expect(await askFor(logsRestored)).toBeGreaterThanOrEqual(askedAt);
  });
});

describe('sqlServerFinishMigration', () => {
  it('waits for a server migrated another way on a wave whose roster has only the others', async () => {
    await saveWaveRoster(MIGRATION_ID, WAVE_ID, [
      rosterEntity('Sql_2', { path: 'mat-backs-up' }),
    ]);
    const caller = taskCaller({
      init: sqlServerFinishMigration.init,
      getState: sqlServerFinishMigration.getState,
    });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    let token: string;
    try {
      token = await startTask(caller, MIGRATION_ID, {
        waveId: WAVE_ID,
        entityIds: ['sql1'],
      });
      await vi.advanceTimersByTimeAsync(10_000);
    } finally {
      vi.useRealTimers();
    }

    const state = await caller.getState({ token });
    expect(state.status).toBe('pending');
    expect(state.entities?.sql1).toMatchObject({
      path: 'other',
      applies: true,
    });
  });
});
