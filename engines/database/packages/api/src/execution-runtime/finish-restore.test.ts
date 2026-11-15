/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import { S3Client } from '@aws-sdk/client-s3';
import {
  finishTask,
  fullRestoreTask,
  logRestoreTask,
} from './fake-rds.test-support.js';
import {
  askedForFinalLogs,
  failureOf,
  MIGRATION_ID,
  sqlServer,
  useFakeSqlServers,
  WAITS_OUT_POLLING_WINDOWS,
  type IFakeSqlServer,
} from './sqlserver-fakes.test-support.js';
import { rosterEntity } from './wave-roster-store.test-support.js';

vi.mock(
  '../sql-server-collector/sqlcmd-executor.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    runSqlInline: (await import('./sqlserver-fakes.test-support.js')).sqlcmd,
  }),
);
vi.mock('../utils/sleep.js', async () => ({
  sleep: (await import('./sqlserver-fakes.test-support.js')).sleep,
}));

import { saveBackupRequest } from './backup-request-store.js';
import { saveFinalLogRecord } from './final-log-store.js';
import { runFinishRestore } from './finish-restore.js';

useFakeSqlServers();

const LOG = 'Sales_20261026025500000_400.trn';
const FINAL_LOG = 'Sales_20261026030000000_480_final.trn';
const HR_LOG = 'Hr_20261026025500000_400.trn';
const HR_FINAL_LOG = 'Hr_20261026030000000_480_final.trn';
const MINUTE = 60_000;

/** A log backup's name, as the source's clock had it at `at`. */
function logName(at: number, firstLsn: number, final = '') {
  const takenAt = new Date(at).toISOString().replace(/\D/g, '').slice(0, 17);
  return `Sales_${takenAt}_${firstLsn}${final}.trn`;
}

/** sql1 with Sales's first log backup in S3, ending at LSN 480. */
async function sql1WithLog(settings: Parameters<typeof sqlServer>[1] = {}) {
  const server = await sqlServer('sql1', settings);
  server.bucket.log('Sales', LOG, { lastLsn: 480n });
  return server;
}

/** sql1 with Sales's log backups in S3, the final one ending at LSN 512. */
async function sql1(settings: Parameters<typeof sqlServer>[1] = {}) {
  const server = await sql1WithLog(settings);
  server.bucket.log('Sales', FINAL_LOG, { lastLsn: 512n });
  return server;
}

function withHrLogs(server: IFakeSqlServer) {
  server.bucket.log('Hr', HR_LOG, { lastLsn: 480n });
  server.bucket.log('Hr', HR_FINAL_LOG, { lastLsn: 512n });
}

/** Sales restoring on RDS from its full backup, which ends at LSN 400. */
function restoringFromFullBackup(server: IFakeSqlServer) {
  return server.rds({
    Sales: {
      state: 'RESTORING',
      redoStartLsn: 400n,
      tasks: [fullRestoreTask()],
    },
  });
}

/** Sales restoring on RDS, with its first log backup restored on top. */
function restoringAfterLog(server: IFakeSqlServer) {
  return server.rds({
    Sales: {
      state: 'RESTORING',
      redoStartLsn: 480n,
      tasks: [fullRestoreTask(), logRestoreTask(LOG)],
    },
  });
}

async function finishRestore(
  { record }: IFakeSqlServer,
  entity = rosterEntity(record.dbIdentifier),
) {
  await askedForFinalLogs(record.dbIdentifier);
  return runFinishRestore(MIGRATION_ID, record, { waveId: 'wave-1', entity });
}

describe('runFinishRestore', WAITS_OUT_POLLING_WINDOWS, () => {
  it('restores the logs up to the final log backup, then brings the database online', async () => {
    const server = await sql1();
    const rds = restoringFromFullBackup(server);

    await expect(finishRestore(server)).resolves.toEqual({
      dbIdentifier: 'sql1',
      databases: [{ databaseName: 'Sales', outcome: 'restored' }],
    });
    expect(rds.events).toEqual([
      `restore ${LOG}`,
      `restore ${FINAL_LOG}`,
      `${LOG}: SUCCESS`,
      `${FINAL_LOG}: SUCCESS`,
      'finish Sales',
      'finish Sales: SUCCESS',
    ]);
  });

  // The upload copies the complete file once the source has finished writing it.
  it('restores again a log RDS failed while only part of it was in S3, as soon as the rest arrives', async () => {
    const server = await sql1WithLog();
    const startedAt = Date.now();
    server.bucket.log('Sales', FINAL_LOG);
    server.bucket.log('Sales', FINAL_LOG, {
      lastLsn: 512n,
      at: startedAt + 4 * MINUTE,
    });
    const rds = restoringFromFullBackup(server);

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
    // Before the log backup interval, after which MAT would restore it again anyway.
    expect(
      (rds.requestedAt.get(`restore ${FINAL_LOG}`) ?? Infinity) - startedAt,
    ).toBeLessThan(5 * MINUTE);
    expect(rds.events).toEqual([
      `restore ${LOG}`,
      `restore ${FINAL_LOG}`,
      `${LOG}: SUCCESS`,
      `${FINAL_LOG}: ERROR`,
      `restore ${FINAL_LOG}`,
      `${FINAL_LOG}: SUCCESS`,
      'finish Sales',
      'finish Sales: SUCCESS',
    ]);
  });

  it('waits to restore a failed log again, though that comes after MAT would otherwise give up on the database', async () => {
    const server = await sql1WithLog({ logBackupIntervalMinutes: 15 });
    server.bucket.log('Sales', FINAL_LOG, { at: Date.now() + 20 * MINUTE });
    server.bucket.log('Sales', FINAL_LOG, {
      lastLsn: 512n,
      at: Date.now() + 35 * MINUTE,
    });
    const rds = restoringAfterLog(server);

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
    expect(rds.events).toEqual([
      `restore ${FINAL_LOG}`,
      `${FINAL_LOG}: ERROR`,
      `restore ${FINAL_LOG}`,
      `${FINAL_LOG}: SUCCESS`,
      'finish Sales',
      'finish Sales: SUCCESS',
    ]);
  });

  // SQL Server writes it to S3 whole, so no other copy comes to wait for.
  it('restores a log RDS failed again at once on a server that backs up to S3, until RDS has failed it three times', async () => {
    const server = await sql1WithLog({
      backupTo: 's3',
      logBackupIntervalMinutes: 60,
    });
    server.bucket.log('Sales', FINAL_LOG);
    const rds = restoringFromFullBackup(server);

    const failure = await failureOf(finishRestore(server));

    expect(
      rds.requests.filter((request) => request === `restore ${FINAL_LOG}`),
    ).toHaveLength(3);
    expect(failure).toContain(`${FINAL_LOG} 3 times in a row`);
  });

  // An earlier run's final log can even be restored onto this one's, when it
  // holds where this run's full backup starts.
  it('does not end at a final log backup an earlier run left, but waits for its own', async () => {
    const earlierFinalLog = 'Sales_20261020030000000_300_final.trn';
    const firstLog = 'Sales_20261026025000000_420.trn';
    const server = await sqlServer('sql1');
    await saveBackupRequest(
      MIGRATION_ID,
      'sql1',
      'final-log-backups',
      new Date('2026-10-26T02:55:00Z'),
    );
    server.bucket.log('Sales', earlierFinalLog, { lastLsn: 420n });
    server.bucket.log('Sales', firstLog, { lastLsn: 480n });
    server.bucket.log('Sales', FINAL_LOG, {
      lastLsn: 512n,
      at: Date.now() + 20 * MINUTE,
    });
    const rds = restoringFromFullBackup(server);

    await finishRestore(server);

    expect(rds.events).toEqual([
      `restore ${earlierFinalLog}`,
      `restore ${firstLog}`,
      `${earlierFinalLog}: SUCCESS`,
      `${firstLog}: SUCCESS`,
      `restore ${FINAL_LOG}`,
      `${FINAL_LOG}: SUCCESS`,
      'finish Sales',
      'finish Sales: SUCCESS',
    ]);
  });

  // Finishing at the latest log in S3 would lose the changes in a final log
  // backup still on its way.
  it('waits for a log backup named as the final one, and gives the upload to run when none arrives', async () => {
    const server = await sql1WithLog();
    const rds = restoringAfterLog(server);

    const failure = await failureOf(finishRestore(server));

    expect(failure).toMatch(/^Sales: /);
    expect(failure).toMatch(/\b30\b/);
    expect(failure).toContain('aws s3 sync');
    expect(rds.events).toEqual([]);
  });

  // A final log backup MAT took again, after a write to the database once
  // the first had started, follows on from the first.
  it('ends at the final log backup MAT took last, through one it took before', async () => {
    const lastFinalLog = 'Sales_20261026031000000_512_final.trn';
    const server = await sql1();
    server.bucket.log('Sales', lastFinalLog, {
      lastLsn: 530n,
      at: Date.now() + 20 * MINUTE,
    });
    await saveFinalLogRecord(MIGRATION_ID, 'sql1', {
      databaseName: 'Sales',
      fileName: lastFinalLog,
    });
    const rds = restoringFromFullBackup(server);

    await finishRestore(server, rosterEntity('sql1', { path: 'mat-backs-up' }));

    expect(rds.events).toEqual([
      `restore ${LOG}`,
      `restore ${FINAL_LOG}`,
      `${LOG}: SUCCESS`,
      `${FINAL_LOG}: SUCCESS`,
      `restore ${lastFinalLog}`,
      `${lastFinalLog}: SUCCESS`,
      'finish Sales',
      'finish Sales: SUCCESS',
    ]);
  });

  // A server continued on a run again has its final log backups taken again,
  // and Restore the logs restores the last run's on the way.
  it("waits for this run's final log backup of a server you back up, once the last run's is restored", async () => {
    const server = await sql1();
    await saveBackupRequest(
      MIGRATION_ID,
      'sql1',
      'final-log-backups',
      new Date(),
    );
    const thisRunsFinalLog = logName(Date.now() + MINUTE, 512, '_final');
    server.bucket.log('Sales', thisRunsFinalLog, {
      lastLsn: 530n,
      at: Date.now() + 20 * MINUTE,
    });
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 512n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(LOG),
          logRestoreTask(FINAL_LOG),
        ],
      },
    });

    await finishRestore(server, rosterEntity('sql1', { path: 'you-back-up' }));

    expect(rds.events).toEqual([
      `restore ${thisRunsFinalLog}`,
      `${thisRunsFinalLog}: SUCCESS`,
      'finish Sales',
      'finish Sales: SUCCESS',
    ]);
  });

  it('carries on through an error that passes, and fails naming it once it has gone on for as long as MAT waits', async () => {
    const slowDown = Object.assign(
      new Error('Please reduce your request rate.'),
      { name: 'SlowDown' },
    );
    const send = vi.mocked(S3Client.prototype.send);
    const server = await sql1();
    restoringFromFullBackup(server);
    for (let i = 0; i < 3; i++) send.mockRejectedValueOnce(slowDown);

    const { databases } = await finishRestore(server);
    send.mockRejectedValue(slowDown);
    const failure = await failureOf(finishRestore(server));

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
    expect(failure).toMatch(/^Sales: /);
    expect(failure).toMatch(/\b30\b/);
    expect(failure).toContain(slowDown.message);
  });

  // Even when the job took it before this step started.
  it('fails, rather than wait for ever, when the log backup job took a log backup after the final one', async () => {
    const jobLog = 'Sales_20261026030500000_512.trn';
    const server = await sql1();
    server.bucket.log('Sales', jobLog, { lastLsn: 540n });
    restoringFromFullBackup(server);

    expect(await failureOf(finishRestore(server))).toContain(jobLog);
  });

  it('waits for the final log backup for as long as the scheduled upload from the source takes to bring it', async () => {
    const server = await sql1WithLog({ logBackupIntervalMinutes: 20 });
    server.bucket.log('Sales', FINAL_LOG, {
      lastLsn: 512n,
      at: Date.now() + 35 * MINUTE,
    });
    restoringAfterLog(server);

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
  });

  it('keeps waiting as long as each log that reaches S3 moves the database on', async () => {
    const nextLog = 'Sales_20261026025800000_480.trn';
    const server = await sql1WithLog();
    server.bucket.log('Sales', nextLog, {
      lastLsn: 500n,
      at: Date.now() + 25 * MINUTE,
    });
    server.bucket.log('Sales', 'Sales_20261026030000000_500_final.trn', {
      lastLsn: 512n,
      at: Date.now() + 50 * MINUTE,
    });
    restoringAfterLog(server);

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
  });

  it('refuses to bring a database online short of its final log backup', async () => {
    const server = await sqlServer('sql1');
    server.bucket.log('Sales', LOG, { lastLsn: 450n });
    server.bucket.log('Sales', FINAL_LOG, { lastLsn: 512n });
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 450n,
        tasks: [fullRestoreTask(), logRestoreTask(LOG)],
      },
    });

    const failure = await failureOf(finishRestore(server));

    expect(failure).toMatch(/^Sales: /);
    expect(failure).toMatch(/\b450\b/);
    expect(failure).toContain(FINAL_LOG);
    expect(rds.events).toEqual([]);
  });

  it('brings a database online only once RDS has no restore of its logs still queued since its full restore', async () => {
    const server = await sql1();
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 512n,
        tasks: [
          logRestoreTask(LOG, 'CANCEL_REQUESTED'),
          fullRestoreTask(),
          logRestoreTask(LOG),
          logRestoreTask(FINAL_LOG),
          logRestoreTask(FINAL_LOG, 'CREATED'),
        ],
      },
    });

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
    expect(rds.events).toEqual([
      `${FINAL_LOG}: ERROR`,
      'finish Sales',
      'finish Sales: SUCCESS',
    ]);
  });

  it('gives up on a log restore stuck in RDS, naming its task', async () => {
    const server = await sql1();
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 480n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(LOG),
          logRestoreTask(FINAL_LOG, 'CANCEL_REQUESTED'),
        ],
      },
    });

    const failure = await failureOf(finishRestore(server));

    expect(failure).toMatch(/^Sales: /);
    expect(failure).toMatch(/\btask 3\b/);
    expect(rds.events).toEqual([]);
  });

  it('waits for the finish an interrupted run left running, instead of starting another', async () => {
    const server = await sql1();
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 512n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(LOG),
          logRestoreTask(FINAL_LOG),
          finishTask('IN_PROGRESS', 3),
        ],
      },
    });

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
    expect(rds.events).toEqual(['finish Sales: SUCCESS']);
  });

  // RDS brings the database online before its finish task ends.
  it('waits for the finish an interrupted run left running on a database now online, then checks it came after the final log backup', async () => {
    const server = await sql1({ databases: ['Sales', 'Hr'] });
    withHrLogs(server);
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 512n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(LOG),
          logRestoreTask(FINAL_LOG),
          finishTask('CREATED', 3),
        ],
      },
      Hr: {
        state: 'ONLINE',
        redoStartLsn: 512n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(HR_LOG),
          logRestoreTask(HR_FINAL_LOG),
          finishTask('IN_PROGRESS', 2),
        ],
      },
    });

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([
      { databaseName: 'Sales', outcome: 'already-online' },
      { databaseName: 'Hr', outcome: 'already-online' },
    ]);
    expect(rds.events).toEqual(['finish Hr: SUCCESS', 'finish Sales: SUCCESS']);
  });

  it("brings each database online without waiting for another's finish", async () => {
    const server = await sql1({ databases: ['Sales', 'Hr'] });
    withHrLogs(server);
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        redoStartLsn: 512n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(LOG),
          logRestoreTask(FINAL_LOG),
          finishTask('IN_PROGRESS', 30),
        ],
      },
      Hr: {
        state: 'RESTORING',
        redoStartLsn: 480n,
        tasks: [fullRestoreTask(), logRestoreTask(HR_LOG)],
      },
    });

    const { databases } = await finishRestore(server);

    expect(databases).toEqual([
      { databaseName: 'Sales', outcome: 'restored' },
      { databaseName: 'Hr', outcome: 'restored' },
    ]);
    expect(rds.events.at(-1)).toBe('finish Sales: SUCCESS');
  });

  it('skips a database finished after its final log backup, and refuses one brought online before', async () => {
    const server = await sql1({ databases: ['Sales', 'Hr'] });
    withHrLogs(server);
    const rds = server.rds({
      Sales: {
        state: 'ONLINE',
        redoStartLsn: 512n,
        tasks: [
          fullRestoreTask(),
          logRestoreTask(LOG),
          logRestoreTask(FINAL_LOG),
          finishTask(),
        ],
      },
      Hr: {
        state: 'ONLINE',
        redoStartLsn: 480n,
        tasks: [fullRestoreTask(), logRestoreTask(HR_LOG), finishTask()],
      },
    });

    const failure = await failureOf(finishRestore(server));

    expect(failure).toMatch(/^Hr: /);
    expect(failure).not.toContain('Sales:');
    expect(rds.events).toEqual([]);
  });
});
