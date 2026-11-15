/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { makeUserTask } from './execution-user-tasks.js';
import {
  forgetExportScnsSentBack,
  forgetFrozenScns,
  forgetRefreshedExportScns,
  showSourceHosts,
  showValidation,
} from './oracle-execution-hooks.js';
import type { IExecutionUserTaskState } from '../schema/execution-tasks.js';
import { ORACLE_EXECUTION_ROUTE } from '../execution-runtime/oracle-execution-route.js';
import {
  loadFrozenScn,
  saveFrozenScn,
} from '../execution-runtime/frozen-scn-store.js';
import {
  loadExportScn,
  saveExportScn,
} from '../execution-runtime/scn-store.js';
import {
  rosterEntity,
  saveWaveRoster,
} from '../execution-runtime/wave-roster-store.test-support.js';
import {
  assessedRecord,
  writeInventoryRevision,
} from './inventory-io.test-support.js';
import {
  startTask,
  taskCaller,
  useTaskTestEnv,
} from './task-state-store.test-support.js';

const MIGRATION_ID = '00000000-0000-0000-0000-000000000000';
const WAVE_ID = '11111111-1111-1111-1111-111111111111';

useTaskTestEnv();

/** A User Task's state as the factory keeps it. */
const taskState = (
  task: Partial<IExecutionUserTaskState> = {},
): IExecutionUserTaskState => ({
  migrationId: MIGRATION_ID,
  callback: 'http://localhost/callback',
  createdAt: '2026-10-28T00:00:00.000Z',
  status: 'pending',
  ...task,
});

describe('forgetFrozenScns', () => {
  it("forgets the frozen SCN of the task's databases, and only theirs", async () => {
    await saveFrozenScn(MIGRATION_ID, 'orcl-a', '100');
    await saveFrozenScn(MIGRATION_ID, 'orcl-b', '200');

    await forgetFrozenScns(taskState({ entityIds: ['orcl-a'] }));

    expect(await loadFrozenScn(MIGRATION_ID, 'orcl-a')).toBeNull();
    expect(await loadFrozenScn(MIGRATION_ID, 'orcl-b')).toBe('200');
  });

  it("clears every database's own SCN, not only the migration-wide one, for a task started without entityIds", async () => {
    // AF1 reads the per-database file, so a migration-wide clear alone would
    // leave an earlier pass's SCN for it to find.
    await saveFrozenScn(MIGRATION_ID, 'orcl-a', '100');
    await saveFrozenScn(MIGRATION_ID, undefined, '300');

    await forgetFrozenScns(taskState());

    expect(await loadFrozenScn(MIGRATION_ID, 'orcl-a')).toBeNull();
    expect(await loadFrozenScn(MIGRATION_ID, undefined)).toBeNull();
  });

  it('forgets nothing without error on a migration that has no stored SCN at all', async () => {
    await expect(forgetFrozenScns(taskState())).resolves.toBeUndefined();
  });

  it('forgets nothing without error for an id that cannot name a store directory', async () => {
    await expect(
      forgetFrozenScns(taskState({ entityIds: ['bad/id'] })),
    ).resolves.toBeUndefined();
  });
});

describe('forgetting Export SCNs (UA3)', () => {
  // In DBA mode A1 only reports what is on file, so a first-pass Export SCN
  // left behind would start CDC there if U2 is not given the new one.
  it('forgets the Export SCN of a database sent back, and only of that one', async () => {
    await saveExportScn(MIGRATION_ID, 'orcl-a', '111');
    await saveExportScn(MIGRATION_ID, 'orcl-b', '222');

    await forgetRefreshedExportScns(
      taskState(),
      {},
      { 'orcl-a': 'completed', 'orcl-b': 'refresh' },
    );

    expect(await loadExportScn(MIGRATION_ID, 'orcl-a')).toBe('111');
    expect(await loadExportScn(MIGRATION_ID, 'orcl-b')).toBeNull();
  });

  it("forgets every database's Export SCN on a whole-wave false decision, and no other's", async () => {
    await saveExportScn(MIGRATION_ID, 'orcl-a', '111');
    await saveExportScn(MIGRATION_ID, 'orcl-b', '222');
    await saveExportScn(MIGRATION_ID, 'orcl-other-wave', '333');

    await forgetExportScnsSentBack(
      taskState(),
      { decision: false },
      { 'orcl-a': 'refresh', 'orcl-b': 'refresh' },
    );

    expect(await loadExportScn(MIGRATION_ID, 'orcl-a')).toBeNull();
    expect(await loadExportScn(MIGRATION_ID, 'orcl-b')).toBeNull();
    expect(await loadExportScn(MIGRATION_ID, 'orcl-other-wave')).toBe('333');
  });

  it('forgets the Export SCN of the task databases when the wave has no roster yet', async () => {
    const ua3 = taskCaller(
      makeUserTask('ua3-app-testing', '# guidance', {
        route: ORACLE_EXECUTION_ROUTE,
        refreshByDatabase: true,
        onProceed: forgetExportScnsSentBack,
      }),
    );
    await saveExportScn(MIGRATION_ID, 'orcl-a', '111');
    const token = await startTask(ua3, MIGRATION_ID, {
      waveId: WAVE_ID,
      entityIds: ['orcl-a', 'orcl-b'],
    });

    await ua3.proceed({ token, decision: false });

    expect(await loadExportScn(MIGRATION_ID, 'orcl-a')).toBeNull();
  });

  it('keeps the Export SCN when every database is approved', async () => {
    await saveExportScn(MIGRATION_ID, 'orcl-a', '111');

    await forgetExportScnsSentBack(
      taskState(),
      { decision: true },
      { 'orcl-a': 'completed' },
    );

    expect(await loadExportScn(MIGRATION_ID, 'orcl-a')).toBe('111');
  });
});

describe('showValidation', () => {
  const compared = (output: Record<string, unknown>) =>
    rosterEntity('orcl-a', {
      steps: {
        'af3-data-validation': {
          status: 'succeeded',
          attempts: 1,
          output,
        },
      },
    });

  it("shows a database's last comparison result", () => {
    const output = {
      rowCountResults: [
        { tableName: 'S.T', sourceCount: 1, targetCount: 2, match: false },
      ],
      checksumResults: [],
      sequenceAdjustments: [],
      pkIntegrityResults: [],
      overallPassed: false,
      completedAt: '2026-10-28T00:00:00.000Z',
    };

    // Written before identityAdjustments existed: the default fills it in.
    expect(showValidation(compared(output))).toEqual({
      validation: { ...output, identityAdjustments: [] },
    });
    // An output that is not a comparison result is left out, not shown broken.
    expect(showValidation(compared({ unexpected: true }))).toEqual({});
  });
});

describe('showSourceHosts', () => {
  it("shows the next A1's Source hosts, with no size only for a database the inventory no longer has", async () => {
    await saveWaveRoster(MIGRATION_ID, WAVE_ID, [
      rosterEntity('orcl-a1', {
        path: 'A',
        succeeded: ['a1-data-pump-export'],
      }),
      rosterEntity('orcl-a2', { path: 'A' }),
      rosterEntity('orcl-b1', { path: 'B' }),
    ]);
    await writeInventoryRevision(MIGRATION_ID, [
      assessedRecord('orcl-a2', { storageUsedGb: 40 }),
    ]);

    const { sourceHosts } = await showSourceHosts(
      taskState({ waveId: WAVE_ID }),
    );

    // No host is recorded, so each database counts as a host of its own.
    expect(sourceHosts).toMatchObject([
      { exportDatabases: ['orcl-a2'], exportGb: 40, sizeUnknown: [] },
      { exportDatabases: ['orcl-b1'], exportGb: 0, sizeUnknown: ['orcl-b1'] },
    ]);
  });
});
