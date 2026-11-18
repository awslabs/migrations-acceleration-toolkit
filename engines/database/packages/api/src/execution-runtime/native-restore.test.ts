/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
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
import { saveFullBackupRecord } from './full-backup-store.js';
import { runFullRestore } from './native-restore.js';
import { loadWaveProgress } from './sqlserver-wave-progress.js';

useFakeSqlServers();

const MINUTE = 60_000;
const GIB = 1024 ** 3;

function fullRestore(
  { record }: IFakeSqlServer,
  entity = rosterEntity(record.dbIdentifier),
) {
  return runFullRestore(MIGRATION_ID, record, { waveId: 'wave-1', entity });
}

/** A server whose full backups of these databases are in its bucket. */
async function backedUp(
  databases: string[],
  settings: Parameters<typeof sqlServer>[1] = {},
) {
  const server = await sqlServer('sql1', { databases, ...settings });
  for (const databaseName of databases) server.bucket.fullBackup(databaseName);
  return server;
}

describe('runFullRestore', WAITS_OUT_POLLING_WINDOWS, () => {
  it('restores every database of the server, skipping those already restoring', async () => {
    const server = await backedUp(['Hr', 'Sales']);
    const rds = server.rds({
      Hr: { state: 'RESTORING', tasks: [fullRestoreTask()] },
    });

    const output = await fullRestore(server);

    expect(rds.requests).toEqual(['restore Sales']);
    expect(output).toEqual({
      dbIdentifier: 'sql1',
      databases: [
        { databaseName: 'Hr', outcome: 'already-restoring' },
        { databaseName: 'Sales', outcome: 'restored' },
      ],
    });
  });

  it('restores a database named like a property every object has', async () => {
    const server = await backedUp(['constructor']);
    const rds = server.rds();

    await fullRestore(server);

    expect(rds.requests).toEqual(['restore constructor']);
  });

  it('fails a migration database whose backup never reaches S3, and restores the rest', async () => {
    const server = await sqlServer('sql1', { databases: ['Hr', 'Sales'] });
    server.bucket.fullBackup('Sales');
    const rds = server.rds();

    await expect(fullRestore(server)).rejects.toThrow(
      /^Hr: .*All its 4 stripes are still missing/,
    );
    expect(rds.requests).toEqual(['restore Sales']);
  });

  // The upload may have copied a stripe SQL Server was still writing, and
  // copies it again on its next run.
  it('restores a backup it did not take once the upload has left it unchanged for its interval since its last change', async () => {
    const server = await sqlServer('sql1', { logBackupIntervalMinutes: 5 });
    const lastChangeAt = Date.now() + 3 * MINUTE;
    server.bucket.fullBackup('Sales', { sizeBytes: 1024 });
    server.bucket.fullBackup('Sales', { at: lastChangeAt });
    const rds = server.rds();

    await fullRestore(server);

    expect(
      (rds.requestedAt.get('restore Sales') ?? 0) - lastChangeAt,
    ).toBeGreaterThanOrEqual(5 * MINUTE);
  });

  it('waits for a stripe still being uploaded, which S3 lists only once its upload is done', async () => {
    const server = await sqlServer('sql1', { logBackupIntervalMinutes: 5 });
    const uploadedAt = Date.now() + 15 * MINUTE;
    server.bucket.fullBackup('Sales');
    server.bucket.upload('Sales/full/Sales_1.bak', { until: uploadedAt });
    server.bucket.put('Sales/full/Sales_1.bak', { at: uploadedAt });
    const rds = server.rds();

    await fullRestore(server);

    expect(rds.requestedAt.get('restore Sales')).toBeGreaterThan(uploadedAt);
  });

  // On a first run, S3 has nothing of it when the step starts.
  it("gives a backup it did not take as long to arrive as MAT's own backup of the server gets, and its restore as long as its size needs", async () => {
    const server = await sqlServer('sql1', { storageUsedGb: 500 });
    server.bucket.fullBackup('Sales', {
      sizeBytes: 100 * GIB,
      at: Date.now() + 90 * MINUTE,
    });
    server.rds({ Sales: { restore: { steps: 540 } } });

    const { databases } = await fullRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
  });

  // An upload that stopped part way stays listed until the bucket aborts it,
  // a day later.
  it('waits for an upload started after the stripe S3 lists, naming how to abort it, but not for one a later upload has overtaken', async () => {
    const server = await sqlServer('sql1', { databases: ['Hr', 'Sales'] });
    const startedAt = Date.now();
    await saveBackupRequest(
      MIGRATION_ID,
      'sql1',
      'full-backups',
      new Date(startedAt),
    );
    server.bucket.upload('Hr/full/Hr_1.bak', {
      startedAt: startedAt + MINUTE,
      until: Infinity,
    });
    server.bucket.fullBackup('Hr', { at: startedAt + 2 * MINUTE });
    server.bucket.fullBackup('Sales', { at: startedAt + MINUTE });
    server.bucket.upload('Sales/full/Sales_1.bak', {
      startedAt: startedAt + 2 * MINUTE,
      until: Infinity,
    });
    const rds = server.rds();

    const failure = await failureOf(fullRestore(server));

    expect(rds.requests).toEqual(['restore Hr']);
    expect(failure).toMatch(/^Sales: /);
    expect(failure).toContain('abort-multipart-upload');
    expect(failure).toContain(
      '"Sales/full/Sales_1.bak" --upload-id "upload-2"',
    );
  });

  it("ignores an upload in a full folder that is not one of the backup's stripes", async () => {
    const server = await sqlServer('sql1', { logBackupIntervalMinutes: 5 });
    const uploadEndsAt = Date.now() + 60 * MINUTE;
    server.bucket.fullBackup('Sales');
    server.bucket.upload('Sales/full/$(touch pwned).bak', {
      until: uploadEndsAt,
    });
    const rds = server.rds();

    await fullRestore(server);

    expect(rds.requestedAt.get('restore Sales')).toBeLessThan(uploadEndsAt);
  });

  // One after the other, each database's wait started only once the one
  // before it had restored.
  it("waits for every database's upload at the same time", async () => {
    const server = await backedUp(['Hr', 'Sales'], {
      logBackupIntervalMinutes: 5,
    });
    const rds = server.rds();
    const startedAt = Date.now();

    await fullRestore(server);

    for (const request of ['restore Hr', 'restore Sales']) {
      expect(
        (rds.requestedAt.get(request) ?? Infinity) - startedAt,
      ).toBeLessThan(7.5 * MINUTE);
    }
  });

  it('leaves databases MAT cannot restore to a manual migration', async () => {
    const server = await sqlServer('sql1', {
      databases: ['Sales', 'Legacy$Db'],
    });
    server.bucket.fullBackup('Sales');
    const rds = server.rds();

    const output = await fullRestore(server);

    expect(rds.requests).toEqual(['restore Sales']);
    expect(output.warnings).toEqual([expect.stringContaining('Legacy$Db')]);
  });

  it('restores only the migration databases, and keeps the warnings about other backups when the restore fails', async () => {
    const server = await backedUp(['Sales']);
    server.bucket.fullBackup('Scratch');
    const rds = server.rds({ Sales: { restore: { outcome: 'ERROR' } } });

    await expect(fullRestore(server)).rejects.toThrow(/Warning: .*Scratch/);
    expect(rds.requests).toEqual(['restore Sales']);
  });

  it('refuses a database of the same name that MAT did not restore', async () => {
    const server = await backedUp(['Sales']);
    const rds = server.rds({
      Sales: {
        state: 'ONLINE',
        tasks: [
          fullRestoreTask({ arn: 'arn:aws:s3:::someone-else/Sales.bak' }),
        ],
      },
    });

    await expect(fullRestore(server)).rejects.toThrow(
      'Sales: Already exists on the target',
    );
    expect(rds.requests).toEqual([]);
  });

  it('says the restore is still running when the polling window ends', async () => {
    const server = await backedUp(['Sales']);
    server.rds({ Sales: { restore: { steps: Infinity } } });

    await expect(fullRestore(server)).rejects.toThrow(
      /task 1 was still IN_PROGRESS after 1\.0h/,
    );
  });

  it('asks for a database left by an earlier failed restore to be dropped', async () => {
    const server = await backedUp(['Sales']);
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        tasks: [
          fullRestoreTask({
            lifecycle: 'ERROR',
            info: 'Backup file is corrupt.',
          }),
        ],
      },
    });

    const failure = await failureOf(fullRestore(server));

    expect(failure).toContain('RDS task 1');
    expect(failure).toContain('Backup file is corrupt.');
    expect(failure).toContain('rds_drop_database');
    expect(rds.requests).toEqual([]);
  });

  // RDS runs two restores at a time and queues the rest.
  it('waits out a restore RDS has queued past its window', async () => {
    const server = await backedUp(['Sales']);
    server.rds({ Sales: { restore: { queued: 400 } } });

    const { databases } = await fullRestore(server);

    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
  });

  it('waits for a restore already in progress instead of starting another', async () => {
    const server = await backedUp(['Sales']);
    const rds = server.rds({
      Sales: {
        state: 'RESTORING',
        tasks: [fullRestoreTask({ lifecycle: 'IN_PROGRESS' })],
      },
    });

    const { databases } = await fullRestore(server);

    expect(rds.requests).toEqual([]);
    expect(databases).toEqual([{ databaseName: 'Sales', outcome: 'restored' }]);
  });

  it('shows a server it cannot reach as failed on the page, saying why', async () => {
    const server = await sqlServer('sql2', { targetAccount: false });

    await expect(fullRestore(server)).rejects.toThrow('no targetAwsAccountId');
    expect(
      await loadWaveProgress(MIGRATION_ID, 'wave-1', 'full-restore', ['sql2']),
    ).toMatchObject({
      databases: [
        {
          dbIdentifier: 'sql2',
          stage: 'failed',
          note: expect.stringContaining('no targetAwsAccountId'),
        },
      ],
    });
  });
});

describe(
  'runFullRestore of a backup MAT took',
  WAITS_OUT_POLLING_WINDOWS,
  () => {
    const salesBackup = {
      databaseName: 'Sales',
      finishedAt: '2026-10-23T02:00:00Z',
      files: [1, 2, 3, 4].map((stripe) => ({
        name: `Sales_${stripe}.bak`,
        sizeBytes: 4096,
      })),
    };

    beforeEach(async () => {
      vi.setSystemTime(new Date('2026-10-23T02:01:00Z'));
      await saveFullBackupRecord(MIGRATION_ID, 'sql1', salesBackup);
    });

    it('waits until every stripe MAT backed up is complete in S3', async () => {
      const server = await sqlServer('sql1');
      const completeAt = Date.now() + 10_000;
      server.bucket.fullBackup('Sales', { sizeBytes: 1024 });
      server.bucket.fullBackup('Sales', { sizeBytes: 4096, at: completeAt });
      const rds = server.rds();

      await expect(
        fullRestore(server, rosterEntity('sql1', { path: 'mat-backs-up' })),
      ).resolves.toEqual({
        dbIdentifier: 'sql1',
        databases: [{ databaseName: 'Sales', outcome: 'restored' }],
      });
      expect(rds.requestedAt.get('restore Sales')).toBeGreaterThanOrEqual(
        completeAt,
      );
    });

    it('restores a backup SQL Server wrote to S3 itself once every stripe is there', async () => {
      const server = await sqlServer('sql1', { backupTo: 's3' });
      server.bucket.fullBackup('Sales', { stripes: 10 });
      const rds = server.rds();
      const startedAt = Date.now();

      const { databases } = await fullRestore(server);

      expect(databases).toEqual([
        { databaseName: 'Sales', outcome: 'restored' },
      ]);
      expect(rds.requestedAt.get('restore Sales')).toBe(startedAt);
    });

    // A server started over still has the last run's backup in S3 until the new
    // one replaces it.
    it("waits for this run's backup rather than restoring the last run's", async () => {
      const server = await sqlServer('sql1', { backupTo: 's3' });
      const requestedAt = Date.now() + 24 * 60 * MINUTE;
      server.bucket.fullBackup('Sales', { stripes: 10 });
      vi.setSystemTime(requestedAt);
      await saveBackupRequest(
        MIGRATION_ID,
        'sql1',
        'full-backups',
        new Date(requestedAt),
      );
      const newBackupAt = requestedAt + 30 * MINUTE;
      server.bucket.fullBackup('Sales', { stripes: 10, at: newBackupAt });
      const rds = server.rds();

      await fullRestore(server);

      expect(rds.requestedAt.get('restore Sales')).toBeGreaterThanOrEqual(
        newBackupAt,
      );
    });

    // MAT's record of a backup outlasts the run that took it.
    it('restores a server you back up on this run from its new backup, though the last one matches what MAT recorded', async () => {
      const server = await sqlServer('sql1', { mode: 'dba' });
      server.bucket.fullBackup('Sales', { sizeBytes: 4096 });
      const requestedAt = Date.now() + 24 * 60 * MINUTE;
      vi.setSystemTime(requestedAt);
      await saveBackupRequest(
        MIGRATION_ID,
        'sql1',
        'full-backups',
        new Date(requestedAt),
      );
      const newBackupAt = requestedAt + 30 * MINUTE;
      server.bucket.fullBackup('Sales', { sizeBytes: 4096, at: newBackupAt });
      const rds = server.rds();

      await fullRestore(server, rosterEntity('sql1', { path: 'you-back-up' }));

      expect(rds.requestedAt.get('restore Sales')).toBeGreaterThanOrEqual(
        newBackupAt,
      );
    });

    // RDS would restore every file in the folder as one backup, and the upload deletes nothing in S3.
    it('does not restore a backup you took while other files are in its full folder, and says to move them off the source, then delete them from S3', async () => {
      const server = await sqlServer('sql1', { mode: 'dba' });
      server.bucket.fullBackup('Sales');
      server.bucket.put('Sales/full/Sales_5 (1).bak');
      server.bucket.put('Sales/full/Sales_6$(touch x).bak');
      const rds = server.rds();

      const failure = await failureOf(
        fullRestore(server, rosterEntity('sql1', { path: 'you-back-up' })),
      );

      expect(failure).toMatch(
        /Sales_5 \(1\)\.bak, Sales_6\$\(touch x\)\.bak are in S3 but not part of this backup.* D:\\Backups\\Sales\\full .* s3:\/\/[^ ]+\/Sales\/full\//,
      );
      expect(
        [
          ...failure.matchAll(
            /aws s3 rm "s3:\/\/[^"]+\/Sales\/full\/([^"]+)"/g,
          ),
        ].map(([, fileName]) => fileName),
      ).toEqual(['Sales_5 (1).bak']);
      expect(
        [...failure.matchAll(/^ {4}aws s3 (rm|sync) /gm)].map(
          ([, command]) => command,
        ),
      ).toEqual(['rm', 'sync', 'sync']);
      expect(failure).toMatch(
        / {4}aws s3 rm .*\n\n.*as the user it runs as.*\n\n {4}aws s3 sync /,
      );
      expect(rds.requests).toEqual([]);
    });

    it('does not restore a backup SQL Server wrote to S3 while another file is in its full folder, and says to delete it there', async () => {
      const server = await sqlServer('sql1', { mode: 'dba', backupTo: 's3' });
      server.bucket.fullBackup('Sales');
      server.bucket.put('Sales/full/Sales_11.bak');
      const rds = server.rds();

      const failure = await failureOf(
        fullRestore(server, rosterEntity('sql1', { path: 'you-back-up' })),
      );

      expect(failure).toMatch(
        /Sales_11\.bak is in S3 but not part of this backup.* Delete it from s3:\/\/[^ ]+\/Sales\/full\//,
      );
      expect(failure).not.toContain('Move it out');
      expect(failure).toMatch(
        /aws s3 rm "s3:\/\/[^"]+\/Sales\/full\/Sales_11\.bak"/,
      );
      expect(rds.requests).toEqual([]);
    });

    it('waits for a restore it submitted before being interrupted, before RDS has created the database', async () => {
      const server = await sqlServer('sql1');
      const rds = server.rds({
        Sales: { tasks: [fullRestoreTask({ lifecycle: 'IN_PROGRESS' })] },
      });

      const { databases } = await fullRestore(server);

      expect(databases).toEqual([
        { databaseName: 'Sales', outcome: 'restored' },
      ]);
      expect(rds.requests).toEqual([]);
    });

    it('refuses a database that is already online, since no logs can follow it, unless MAT brought it online after its final log on a server continued on a run again', async () => {
      await askedForFinalLogs('sql1');
      const finalLog = 'Sales_20261023030000000_480_final.trn';
      const server = await sqlServer('sql1', { databases: ['Sales', 'Hr'] });
      server.bucket.log('Sales', finalLog, { lastLsn: 512n });
      const rds = server.rds({
        Sales: {
          state: 'ONLINE',
          tasks: [fullRestoreTask(), logRestoreTask(finalLog), finishTask()],
        },
        Hr: { state: 'ONLINE', tasks: [fullRestoreTask(), finishTask()] },
      });

      await expect(fullRestore(server)).rejects.toThrow(
        /^Sales, Hr: Already online on the target/,
      );
      const failure = await failureOf(
        fullRestore(
          server,
          rosterEntity('sql1', { succeeded: ['sql-server-finish-restore'] }),
        ),
      );

      expect(failure).toMatch(/^Hr: /);
      expect(failure).not.toContain('Sales:');
      expect(rds.requests).toEqual([]);
    });
  },
);
