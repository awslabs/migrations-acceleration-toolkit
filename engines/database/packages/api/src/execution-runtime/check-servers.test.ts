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
  failureOf,
  MIGRATION_ID,
  sqlServer,
  useFakeSqlServers,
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

import { runServerChecks } from './check-servers.js';

useFakeSqlServers();

function checkServer(
  { record }: IFakeSqlServer,
  entity = rosterEntity(record.dbIdentifier),
) {
  return runServerChecks(MIGRATION_ID, record, { entity });
}

describe('runServerChecks', () => {
  it('passes a server whose applications are still running, naming other tools that back up its log', async () => {
    const server = await sqlServer('sql1');
    server.source({
      logBackups: [
        {
          databaseName: 'Sales',
          finishedAt: '2026-10-23T01:00:00',
          userName: 'CORP\\svc-backup',
          software: 'Veeam Backup & Replication',
          device: '{8F1C-22}1',
        },
        {
          databaseName: 'Sales',
          finishedAt: '2026-10-23T01:05:00',
          userName: 'SQL1\\mat',
          software: 'Microsoft SQL Server',
          device: 'd:\\backups\\Sales\\logs\\Sales_20261023010500000.trn',
        },
      ],
    });
    server.rds();

    const { failure, warnings } = await checkServer(server);

    expect(failure).toBeUndefined();
    expect(warnings).toHaveLength(1);
    for (const token of ['Sales', 'CORP\\svc-backup', 'Veeam']) {
      expect(warnings?.[0]).toContain(token);
    }
  });

  it("says the log backups MAT's login took somewhere else are an earlier run's", async () => {
    const server = await sqlServer('sql1');
    server.source({
      logBackups: [
        {
          databaseName: 'Sales',
          finishedAt: '2026-10-23T01:00:00',
          userName: 'mat_backup',
          software: 'Microsoft SQL Server',
          device:
            's3://old-landing.s3.us-east-1.amazonaws.com/Sales/logs/Sales_1.trn',
        },
      ],
    });
    server.rds();

    const { warnings } = await checkServer(server);

    expect(warnings).toHaveLength(1);
    expect(warnings?.[0]).toContain('an earlier run');
    expect(warnings?.[0]).not.toContain('Something else');
  });

  it('lists every problem, on both the source and the target', async () => {
    const server = await sqlServer('sql1');
    server.source({
      majorVersion: 16,
      canCreateJobs: false,
      agent: 'Stopped',
      databases: {
        Sales: {
          recoveryModel: 'SIMPLE',
          filestream: true,
          fileWithoutGuid: true,
          tde: true,
        },
      },
    });
    server.rds({ Sales: { state: 'ONLINE' } }, 15);

    const failure = await failureOf(checkServer(server));

    for (const token of [
      'SQLAgentUserRole',
      'Stopped',
      'SIMPLE',
      'FILESTREAM',
      'file_guid',
      'TDE',
      'ONLINE',
    ]) {
      expect(failure).toContain(token);
    }
    expect(failure).toMatch(/\b16\b.*\b15\b/);
  });

  it("gives a problem two databases share one item, naming both, apart from the server's other problems and its warnings", async () => {
    const server = await sqlServer('sql1', {
      databases: ['Sales', 'Hr'],
      logBackupIntervalMinutes: 1,
    });
    server.source({
      agent: 'Stopped',
      databases: {
        Sales: { recoveryModel: 'SIMPLE' },
        Hr: { recoveryModel: 'SIMPLE' },
      },
    });
    server.rds();

    const failure = await failureOf(checkServer(server));

    expect(failure.split('\n').filter((line) => line.startsWith('- '))).toEqual(
      [
        expect.stringContaining('Agent is Stopped'),
        expect.stringMatching(/^- Sales, Hr: .*SIMPLE recovery model/),
        expect.stringMatching(/^- Warning: .*log restores/),
      ],
    );
  });

  it('refuses a source older than SQL Server 2012, which the backup SQL needs', async () => {
    const server = await sqlServer('sql1');
    server.source({ majorVersion: 10 });
    server.rds();

    expect(await failureOf(checkServer(server))).toMatch(
      /major version 10\b.* 2012/,
    );
  });

  it('warns when RDS could not restore the logs as fast as the server backs them up', async () => {
    const server = await sqlServer('sql1', {
      databases: ['Sales', 'Hr'],
      logBackupIntervalMinutes: 1,
    });
    server.source();
    server.rds();

    const { warnings } = await checkServer(server);

    expect(warnings).toEqual([
      expect.stringMatching(/about 120 log restores.* at least 4 minutes/),
    ]);
  });

  it('backs up straight to S3 only from SQL Server 2022, once the server has reached the bucket', async () => {
    const server = await sqlServer('sql1', { backupTo: 's3' });
    server.rds({}, 16);
    server.source({ majorVersion: 16, s3CheckError: 'Access is denied.' });
    const failure = await failureOf(checkServer(server));
    expect(failure).toContain(
      's3://sql1-landing-123456789012.s3.us-east-1.amazonaws.com',
    );
    expect(failure).toContain('Msg 3201: Access is denied.');

    const source = server.source({ majorVersion: 16 });
    await expect(checkServer(server)).resolves.toEqual({
      dbIdentifier: 'sql1',
    });
    expect(source.events).toEqual(['check S3 with Sales']);

    server.source({ majorVersion: 15 });
    expect(await failureOf(checkServer(server))).toContain('version 15');
  });

  it('checks the path to S3 with a database whose log MAT can back up', async () => {
    const server = await sqlServer('sql1', {
      backupTo: 's3',
      databases: ['Sales', 'Hr'],
    });
    server.rds({}, 16);
    const source = server.source({
      majorVersion: 16,
      databases: { Sales: { state: 'RESTORING' } },
    });

    await failureOf(checkServer(server));

    expect(source.events).toEqual(['check S3 with Hr']);
  });

  it('says nothing needs fixing when the path to S3 goes unchecked only because no log chain has started', async () => {
    const server = await sqlServer('sql1', { backupTo: 's3' });
    server.rds({}, 16);

    server.source({
      majorVersion: 16,
      databases: { Sales: { logChainStarted: false } },
    });
    expect((await checkServer(server)).warnings).toEqual([
      expect.stringMatching(/could not check .* S3.* Nothing needs fixing/),
    ]);

    server.source({
      majorVersion: 16,
      databases: { Sales: { state: 'RESTORING' } },
    });
    const failure = await failureOf(checkServer(server));
    expect(failure).toMatch(/could not check .* S3/);
    expect(failure).not.toContain('Nothing needs fixing');
  });

  // The check holds all the log since the last log backup, which can take
  // hours once the customer's own log backups are paused.
  it('gives the check of the path to S3 as long as a backup, and only warns when it runs out of time', async () => {
    const server = await sqlServer('sql1', { backupTo: 's3' });
    server.rds({}, 16);

    server.source({ majorVersion: 16, s3CheckMinutes: 30 });
    await expect(checkServer(server)).resolves.toEqual({
      dbIdentifier: 'sql1',
    });

    server.source({ majorVersion: 16, s3CheckMinutes: 120 });
    const { failure, warnings } = await checkServer(server);
    expect(failure).toBeUndefined();
    expect(warnings).toEqual([
      expect.stringMatching(/COPY_ONLY log backup of Sales.* after 1\.0 hours/),
    ]);
  });

  it('says the restore picks up from a database already restoring on the target, and how to start over', async () => {
    const server = await sqlServer('sql1');
    server.source();
    server.rds({ Sales: { state: 'RESTORING' } });

    const { failure, warnings } = await checkServer(server);

    expect(failure).toBeUndefined();
    expect(warnings).toEqual([
      expect.stringMatching(
        /^Sales: It is already restoring .*rds_drop_database N'Sales'/,
      ),
    ]);
  });

  it('checks only the target of a server you back up, which MAT does not log in to', async () => {
    const server = await sqlServer('sql1', { mode: 'dba' });
    const source = server.source({ agent: 'Stopped' });
    server.rds({ Sales: { state: 'ONLINE' } });

    const failure = await failureOf(checkServer(server));

    expect(failure).toContain('Sales: It already exists on the RDS target');
    expect(source.statements).toEqual([]);
  });

  it.each([
    [
      'has no login in its secret yet',
      'placeholders',
      'not in sql1-source-db-credentials yet',
    ],
    [
      'cannot read its secret',
      'unreadable',
      'cannot read sql1-source-db-credentials',
    ],
  ] as const)(
    'says when MAT %s, and still checks the target',
    async (_, sourceSecret, sourceProblem) => {
      const server = await sqlServer('sql1', { sourceSecret });

      const failure = await failureOf(checkServer(server));

      expect(failure).toContain(sourceProblem);
      expect(failure).toContain('MAT could not check the RDS target');
    },
  );

  it.each([
    [
      'on a laptop',
      { AWS_DEPLOYMENT: '' },
      "Connect this computer to the server's VPC",
    ],
    ['in AWS', { AWS_DEPLOYMENT: '1' }, 'Check the peering is active'],
  ] as const)(
    'points MAT %s that cannot reach the RDS target to the step that connects it',
    async (_, env, step) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      const server = await sqlServer('sql1');
      server.source();
      server.unreachableRds();

      const failure = await failureOf(checkServer(server));

      expect(failure).toContain(
        'could not connect to SQL Server at sql1.rds.test',
      );
      expect(failure).toContain(`${step} on Connect MAT to the target VPC`);
    },
  );

  // SQL Server takes backup devices of up to 259 characters, and a log
  // backup's holds the database's name twice.
  it.each([
    ['s3', ': Its backups to S3 would have URLs'],
    ['source-disk', ': Its backup files would have paths'],
  ] as const)(
    'refuses a database whose backup locations would be too long, backing up to %s',
    async (backupTo, locations) => {
      const name = 'S'.repeat(100);
      const server = await sqlServer('sql1', { backupTo, databases: [name] });

      expect(await failureOf(checkServer(server))).toContain(
        `${name}${locations}`,
      );
    },
  );

  it('passes a database MAT already brought online after its final log, on a server continued on a run again', async () => {
    await askedForFinalLogs('sql1');
    const finalLog = 'Sales_20261026030000000_480_final.trn';
    const server = await sqlServer('sql1', { databases: ['Sales', 'Hr'] });
    server.source();
    server.bucket.log('Sales', finalLog, { lastLsn: 512n });
    server.rds({
      Sales: {
        state: 'ONLINE',
        tasks: [fullRestoreTask(), logRestoreTask(finalLog), finishTask()],
      },
      Hr: { state: 'ONLINE', tasks: [fullRestoreTask(), finishTask()] },
    });

    const failure = await failureOf(
      checkServer(
        server,
        rosterEntity('sql1', { succeeded: ['sql-server-finish-restore'] }),
      ),
    );

    expect(failure).toMatch(/^Hr: It already exists on the RDS target/);
    expect(failure).not.toContain('Sales');
    expect(await failureOf(checkServer(server))).toContain(
      'Sales, Hr: It already exists on the RDS target (ONLINE)',
    );
  });

  it('says SQL Server Agent is missing where the edition has none', async () => {
    const server = await sqlServer('sql1');
    server.source({ agent: null });
    server.rds();

    expect(await failureOf(checkServer(server))).toContain(
      'SQL Server Agent is not installed on SQL1',
    );
  });
});
