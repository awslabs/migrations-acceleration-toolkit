/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'crypto';
import { updateRosterStep } from '../execution-runtime/wave-roster-store.js';
import {
  rosterEntity,
  saveWaveRoster,
} from '../execution-runtime/wave-roster-store.test-support.js';
import { SQLSERVER_STEPS } from '../execution-runtime/sqlserver-steps.js';
import { useTaskTestEnv } from './task-state-store.test-support.js';
import {
  asyncStepFindings,
  logRestoresStoppedNote,
  renderLogRestorePasses,
  renderWaveProgress,
} from './sqlserver-execution-status.js';

const NOW = new Date('2026-10-28T02:20:00.000Z');

/** The table row of a database, or of a server with no databases listed. */
const row = (markdown: string, label: string) =>
  markdown.split('\n').find((line) => line.startsWith(`| ${label} |`));

describe('renderWaveProgress', () => {
  it('shows how far each database has got, what RDS is on, and when MAT gives up', () => {
    const hr = row(
      renderWaveProgress(
        'finish-restore',
        {
          checkedAt: '2026-10-28T02:19:00.000Z',
          databases: [
            {
              dbIdentifier: 'sql1',
              databaseName: 'Hr',
              stage: 'restoring-logs',
              queued: 24,
              caughtUpTo: '2026-10-28T01:20:00.000Z',
              waitingOn: {
                taskId: '170',
                lifecycle: 'IN_PROGRESS',
                fileName: 'Hr_20261028012500000_400.trn',
              },
              finalLog: 'Hr_20261028021500000_480_final.trn',
              givesUpAt: '2026-10-28T02:50:00.000Z',
            },
          ],
        },
        NOW,
      ),
      'sql1 / Hr',
    );

    expect(hr).toContain('24 logs');
    expect(hr).toContain('task 170');
    expect(hr).toContain('Hr\\_20261028021500000\\_480\\_final\\.trn');
    expect(hr).toContain('in 30 minutes');
  });
});

describe('renderLogRestorePasses', () => {
  it('shows how far each database has got, and why one is stuck', () => {
    const markdown = renderLogRestorePasses(
      ['sql1', 'sql2', 'sql3'],
      [
        {
          finishedAt: '2026-10-28T02:18:00.000Z',
          dbIdentifier: 'sql1',
          databases: [
            {
              databaseName: 'Sales',
              outcome: 'restoring',
              caughtUpTo: '2026-10-27T23:05:00.000Z',
              queued: ['Sales_2.trn'],
              failedRestore: {
                fileName: 'Sales_2.trn',
                taskId: '18',
                lifecycle: 'ERROR',
                taskInfo: 'Filemark on device is not aligned.',
              },
            },
          ],
          warnings: ['No new log backup of Hr has reached S3 for 10 minutes.'],
        },
        {
          finishedAt: '2026-10-28T02:12:00.000Z',
          dbIdentifier: 'sql2',
          databases: [],
          failure: 'connect ETIMEDOUT 10.0.0.5:1433\n    at TCPConnectWrap',
        },
      ],
      NOW,
    );
    const sales = row(markdown, 'sql1 / Sales');

    expect(markdown).toContain('02:18 UTC (2 minutes ago)');
    expect(sales).toContain('3 hours ago');
    expect(sales).toContain('| 1 log |');
    expect(sales).toContain('Sales\\_2\\.trn');
    expect(row(markdown, 'sql2')).toContain(
      'ETIMEDOUT 10\\.0\\.0\\.5:1433 at TCPConnectWrap',
    );
    expect(row(markdown, 'sql3')).toBeDefined();
    expect(markdown).toContain('reached S3 for 10 minutes\\.');
  });

  it('lists no server before MAT has finished its first pass', () => {
    expect(renderLogRestorePasses(['sql1'], [], NOW)).not.toContain('sql1');
  });
});

describe('logRestoresStoppedNote', () => {
  useTaskTestEnv();

  it('names the servers on the wave whose log restores failed, and nothing otherwise', async () => {
    const migrationId = randomUUID();
    const state = {
      migrationId,
      waveId: 'wave-1',
      entityIds: ['sql1', 'sql_2'],
    };
    await saveWaveRoster(migrationId, 'wave-1', [
      rosterEntity('sql1', {
        state: 'excluded',
        steps: {
          [SQLSERVER_STEPS.restoreLogs]: { status: 'failed', attempts: 1 },
        },
      }),
      rosterEntity('sql_2'),
    ]);
    expect(await logRestoresStoppedNote(state)).toBe('');

    await updateRosterStep(
      migrationId,
      'wave-1',
      'sql_2',
      SQLSERVER_STEPS.restoreLogs,
      {
        status: 'failed',
        attempts: 1,
      },
    );
    const note = await logRestoresStoppedNote(state);

    expect(note).toContain('sql\\_2');
    expect(note).not.toContain('sql1');
  });
});

describe('asyncStepFindings', () => {
  useTaskTestEnv();

  const state = {
    migrationId: randomUUID(),
    callback: 'http://backend/callback',
    createdAt: '2026-10-28T01:00:00.000Z',
  };

  const succeeded = (output: Record<string, unknown>) => ({
    status: 'succeeded' as const,
    attempts: 1,
    output,
  });

  it('lists what a step found on each server it got through, leaving the failures to the alert', async () => {
    const findings = await asyncStepFindings({
      ...state,
      status: 'running',
      entities: {
        sql_1: succeeded({
          dbIdentifier: 'sql_1',
          databases: [{ databaseName: 'Sales', outcome: 'backed-up' }],
          warnings: ['Hr is not read-only, so nothing stops a write.'],
        }),
        sql2: {
          status: 'failed',
          attempts: 1,
          message: 'Hr: Msg 3201: Cannot open backup device.',
        },
        sql3: {
          status: 'pending',
          attempts: 1,
          message: 'MAT stopped this when sql2 failed.',
        },
        sql4: { status: 'running', attempts: 1 },
      },
    });

    expect(findings).toContain('### sql\\_1');
    expect(findings).toContain('Hr is not read\\-only');
    expect(findings).not.toContain('Sales');
    expect(findings).not.toContain('Msg 3201');
    expect(findings).not.toContain('stopped this when sql2 failed');
    expect(findings).not.toContain('sql4');
  });

  it('says nothing was found only once the step has run', async () => {
    const entities = { sql1: succeeded({ dbIdentifier: 'sql1' }) };

    expect(
      await asyncStepFindings({ ...state, status: 'running', entities }),
    ).toBe('');
    expect(
      await asyncStepFindings({ ...state, status: 'completed', entities }),
    ).not.toBe('');
  });

  it('leaves out what an excluded server found before', async () => {
    await saveWaveRoster(state.migrationId, undefined, [
      rosterEntity('sql1'),
      rosterEntity('sql2', { state: 'excluded' }),
    ]);

    const findings = await asyncStepFindings({
      ...state,
      status: 'running',
      entities: {
        sql1: succeeded({
          dbIdentifier: 'sql1',
          warnings: ['Hr is not read-only.'],
        }),
        sql2: succeeded({
          dbIdentifier: 'sql2',
          warnings: ['Sales is not read-only.'],
        }),
      },
    });

    expect(findings).toContain('Hr is not');
    expect(findings).not.toContain('Sales is not');
  });
});
