/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import {
  finishTask,
  fullRestoreTask,
  logRestoreTask,
} from './fake-rds.test-support.js';
import {
  askedForFinalLogs,
  MIGRATION_ID,
  sqlServer,
  useFakeSqlServers,
} from './sqlserver-fakes.test-support.js';
import { rosterEntity } from './wave-roster-store.test-support.js';

vi.mock(
  '../sql-server-collector/sqlcmd-executor.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    runSqlInline: (await import('./sqlserver-fakes.test-support.js')).sqlcmd,
  }),
);

import { restoreDatabaseLogs, restoreServerLogs } from './log-restore.js';
import { openRestoreServer } from './rds-target.js';

const SALES_LOG = 'Sales_20261023024500000_320.trn';

describe('restoreServerLogs', () => {
  useFakeSqlServers();

  it('restores the uploaded logs onto each restoring database, the final one too, counting only tasks since its full restore', async () => {
    const l2 = 'Sales_20261023025000000_376_final.trn';
    const hrFinal = 'Hr_20261023025000000_376_final.trn';
    const server = await sqlServer('sql1', {
      databases: ['Sales', 'Hr', 'Ops'],
    });
    server.bucket.log('Sales', SALES_LOG, { lastLsn: 376n });
    server.bucket.log('Sales', l2, { lastLsn: 400n });
    server.bucket.log('Sales', 'Sales_old.trn');
    server.bucket.log('Hr', hrFinal, { lastLsn: 400n });
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 350n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(SALES_LOG),
          fullRestoreTask(),
        ],
      },
      Hr: {
        state: 'ONLINE',
        tasks: [fullRestoreTask(), logRestoreTask(hrFinal), finishTask()],
      },
    });

    const { databases, warnings } = await restoreServerLogs(
      MIGRATION_ID,
      server.record,
      rosterEntity('sql1'),
      new Map(),
    );

    expect(rds.requests).toEqual([`restore ${SALES_LOG}`, `restore ${l2}`]);
    expect(databases).toEqual([
      {
        databaseName: 'Sales',
        outcome: 'restoring',
        queued: [SALES_LOG, l2],
      },
      {
        databaseName: 'Hr',
        outcome: 'failed',
        cannotContinue: true,
        message: expect.stringMatching(/^Already online/),
      },
      {
        databaseName: 'Ops',
        outcome: 'failed',
        cannotContinue: true,
        message: expect.stringMatching(/^Not on the target/),
      },
    ]);
    expect(warnings).toEqual([expect.stringMatching(/^Sales_old\.trn in /)]);
  });

  it('counts a database MAT brought online after its final log as caught up, on a server continued on a run again', async () => {
    await askedForFinalLogs('sql1');
    const hrFinal = 'Hr_20261023025000000_376_final.trn';
    const server = await sqlServer('sql1', { databases: ['Hr'] });
    server.bucket.log('Hr', hrFinal, { lastLsn: 400n });
    server.rds({
      Hr: {
        state: 'ONLINE',
        tasks: [fullRestoreTask(), logRestoreTask(hrFinal), finishTask()],
      },
    });

    const { databases } = await restoreServerLogs(
      MIGRATION_ID,
      server.record,
      rosterEntity('sql1', { succeeded: ['sql-server-finish-restore'] }),
      new Map(),
    );

    expect(databases).toMatchObject([
      { databaseName: 'Hr', outcome: 'caught-up' },
    ]);
  });

  it('fails only that pass for a database online on the target when MAT cannot check its restore finished', async () => {
    await askedForFinalLogs('sql1');
    const hrFinal = 'Hr_20261023025000000_376_final.trn';
    const server = await sqlServer('sql1', { databases: ['Hr'] });
    server.bucket.log('Hr', hrFinal, { lastLsn: 400n });
    const rds = server.rds({
      Hr: {
        state: 'ONLINE',
        tasks: [fullRestoreTask(), logRestoreTask(hrFinal), finishTask()],
      },
    });
    const answer = rds.answer.bind(rds);
    let checked = false;
    rds.answer = (sql) => {
      if (!checked && sql.includes("'FINISH_RESTORE'")) {
        checked = true;
        throw new Error('Connection reset');
      }
      return answer(sql);
    };
    const pass = async () =>
      (
        await restoreServerLogs(
          MIGRATION_ID,
          server.record,
          rosterEntity('sql1', { succeeded: ['sql-server-finish-restore'] }),
          new Map(),
        )
      ).databases;

    const [failed] = await pass();

    expect(failed).toMatchObject({
      databaseName: 'Hr',
      outcome: 'failed',
      message: expect.stringContaining('could not check'),
    });
    expect(failed).not.toHaveProperty('cannotContinue');
    expect(await pass()).toMatchObject([
      { databaseName: 'Hr', outcome: 'caught-up' },
    ]);
  });

  it('counts a failed log it waits to restore again as not queued', async () => {
    const server = await sqlServer('sql1');
    server.bucket.log('Sales', SALES_LOG);
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 350n,
        tasks: [fullRestoreTask(), logRestoreTask(SALES_LOG, 'ERROR')],
      },
    });
    const { target } = await openRestoreServer(MIGRATION_ID, server.record);

    const round = await restoreDatabaseLogs(target, 'Sales', 5, new Map(), {
      retryFailedLogAfterMs: 15 * 60_000,
    });

    expect(round.failedLogRetryAt).toBeDefined();
    expect(round.restore).toEqual([]);
    expect(round.result.queued).toBeUndefined();
    expect(rds.requests).toEqual([]);
  });

  it('stops before queuing again a log RDS has failed three times', async () => {
    const server = await sqlServer('sql1');
    server.bucket.log('Sales', SALES_LOG);
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 350n,
        tasks: [fullRestoreTask()],
      },
    });
    const failedLogs = new Map();
    const pass = async () => {
      const { databases } = await restoreServerLogs(
        MIGRATION_ID,
        server.record,
        rosterEntity('sql1'),
        failedLogs,
      );
      vi.setSystemTime(Date.now() + 5 * 60_000);
      return databases[0];
    };

    for (let i = 0; i < 3; i++) await pass();
    const stopped = await pass();

    expect(rds.requests).toEqual(Array(3).fill(`restore ${SALES_LOG}`));
    expect(stopped).toMatchObject({
      databaseName: 'Sales',
      outcome: 'failed',
      cannotContinue: true,
      message: expect.stringContaining(SALES_LOG),
    });
  });
});
