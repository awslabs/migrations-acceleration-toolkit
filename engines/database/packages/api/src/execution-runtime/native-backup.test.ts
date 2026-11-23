/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi } from 'vitest';
import {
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

import { loadFinalLogsOfRun } from './restore-finished.js';
import { loadFullBackupRecords } from './full-backup-store.js';
import { runFinalLogBackup, runFullBackup } from './native-backup.js';
import {
  buildBackupPreflightSql,
  parseBackupPreflight,
} from './backup-preflight-tsql-templates.js';
import { writableFindings } from './source-checks.js';

useFakeSqlServers();

const sql1 = (settings: Parameters<typeof sqlServer>[1] = {}) =>
  sqlServer('sql1', { databases: ['Sales', 'Hr'], ...settings });

const fullBackup = ({ record }: IFakeSqlServer) =>
  runFullBackup(MIGRATION_ID, record);
const finalLogBackup = ({ record }: IFakeSqlServer) =>
  runFinalLogBackup(MIGRATION_ID, record);

describe('runFullBackup', () => {
  it('starts the log backups, then backs up while the applications run and records each backup', async () => {
    const server = await sql1();
    const source = server.source({
      databases: {
        Sales: { readOnly: false, sessions: 3 },
        Hr: { logChainStarted: false },
      },
    });

    const { databases, failure } = await fullBackup(server);

    expect(failure).toBeUndefined();
    expect(databases).toEqual([
      { databaseName: 'Sales', outcome: 'backed-up' },
      { databaseName: 'Hr', outcome: 'backed-up' },
    ]);
    expect(source.events).toEqual([
      'create log backup job',
      'back up Sales',
      'back up Hr',
    ]);
    const { Sales } = await loadFullBackupRecords(MIGRATION_ID, 'sql1');
    expect(Sales.finishedAt).toBe(`${new Date().toISOString().slice(0, 19)}Z`);
    expect(Sales.files.map(({ name }) => name)).toEqual([
      'Sales_1.bak',
      'Sales_2.bak',
      'Sales_3.bak',
      'Sales_4.bak',
    ]);
  });

  it('fails a database whose log something else backed up after the full backup', async () => {
    const server = await sql1();
    server.source({
      logBackups: [
        {
          databaseName: 'Sales',
          finishedAt: '2026-10-23T02:00:30',
          userName: 'SQL1\\mat',
          software: 'Microsoft SQL Server',
          device:
            'D:\\Backups\\Sales\\logs\\Sales_20261023020030000_42000000037600001.trn',
        },
        {
          databaseName: 'Hr',
          finishedAt: '2026-10-23T02:05:00',
          userName: 'CORP\\svc-backup',
          software: 'Veeam Backup & Replication',
          device: '{8F1C-22}1',
        },
      ],
    });

    const failure = await failureOf(fullBackup(server));

    expect(failure).toMatch(/^Hr: .*CORP\\svc-backup with Veeam/);
    expect(failure).not.toContain('Sales:');
  });

  it('refuses before backing up anything when log shipping cannot work or the disk is too small', async () => {
    const server = await sql1();
    const source = server.source({
      agent: 'Stopped',
      databases: {
        Sales: { recoveryModel: 'SIMPLE', usedGib: 40 },
        Hr: {
          usedGib: 30,
          tde: true,
          otherFullFolderFiles: ['old.bak'],
        },
      },
      volumes: { 'D:\\': 1024, 'd:\\backups\\': 65 },
    });

    const failure = await failureOf(fullBackup(server));

    for (const problem of [
      'Agent is Stopped',
      'Sales: It uses the SIMPLE recovery model',
      'Hr: It is encrypted with TDE',
      'old.bak',
      'D:\\Backups\\Hr\\full',
      'd:\\backups\\\\, which has 65.0 GiB free',
      'the full backups need 70.0 GiB',
    ]) {
      expect(failure).toContain(problem);
    }
    expect(source.events).toEqual([]);
  });

  it('warns instead of refusing where it cannot be sure', async () => {
    const server = await sqlServer('sql1', {
      backupFolder: '/var/opt/mssql/backup',
    });
    server.source({ machineName: 'SQL2', volumes: { '/': 1 } });

    const { warnings } = await fullBackup(server);

    expect(warnings).toEqual([
      expect.stringMatching(
        /free space for \/var\/opt\/mssql\/backup.* 1\.0 GiB/,
      ),
      expect.stringMatching(/connects to SQL2, .* as sql1/),
    ]);
  });

  // MAT deletes no log backup, so they stay as long as the migration: the full backups are what must fit.
  it('needs room only for the full backups, and says how much log a day stays where msdb shows it', async () => {
    const server = await sql1();
    server.source({
      databases: {
        Sales: { usedGib: 40, logGibLastDay: 5 },
        Hr: { usedGib: 30 },
      },
      volumes: { 'D:\\': 70 },
    });

    const { failure, warnings } = await fullBackup(server);

    expect(failure).toBeUndefined();
    expect(warnings).toEqual([
      expect.stringMatching(/^Sales: .*5\.0 GiB.*D:\\Backups\\Sales\\logs/),
    ]);
  });

  it('reports each database that fails and still backs up the rest', async () => {
    const server = await sql1();
    const source = server.source({
      databases: { Sales: { backupError: 'Cannot open backup device.' } },
    });

    expect(await failureOf(fullBackup(server))).toContain(
      'Sales: Msg 3201: Cannot open backup device.',
    );
    expect(source.events).toEqual([
      'create log backup job',
      'back up Sales',
      'back up Hr',
    ]);
  });

  it("waits for each full backup as long as its database's size needs, past 12 hours, and says when one ran out of that time", async () => {
    const server = await sql1();
    server.source({
      databases: {
        Sales: { usedGib: 1024, backupMinutes: 13 * 60 },
        Hr: { backupMinutes: 120 },
      },
      volumes: { 'D:\\': 2048 },
    });

    const failure = await failureOf(fullBackup(server));

    expect(failure).toMatch(/^Hr: .*full backup after 1\.0 hours.* 1\.0 GiB/);
    expect(failure).not.toContain('Sales:');
  });

  it('backs up nothing when the log backup job cannot be created, and says what else it found', async () => {
    const server = await sql1();
    const source = server.source({
      jobError: 'EXECUTE permission denied',
      machineName: 'SQL2',
    });

    const failure = await failureOf(fullBackup(server));

    expect(failure).toContain('Msg 229: EXECUTE permission denied');
    expect(failure).toMatch(/Warning: .*connects to SQL2/);
    expect(source.events).toEqual(['create log backup job']);
  });
});

describe('writableFindings', () => {
  const preflightOf = async (
    options: Parameters<IFakeSqlServer['source']>[0],
  ) => {
    const server = await sql1();
    const { stdout } = server
      .source(options)
      .answer(buildBackupPreflightSql(['Sales']), 60_000);
    return parseBackupPreflight(stdout).databases[0];
  };

  // Even without the VIEW SERVER STATE finding beside it.
  it('refuses a database it could not check for a transaction that wrote to it', async () => {
    const sales = await preflightOf({
      canViewServerState: false,
      databases: { Sales: { readOnly: false } },
    });

    expect(writableFindings(sales)).toEqual([
      expect.objectContaining({
        blocks: true,
        message: expect.stringMatching(/could not see whether a transaction/),
      }),
    ]);
  });

  it('refuses sessions connected to a database whose filegroups it could not read', async () => {
    const sales = await preflightOf({
      databases: {
        Sales: { readOnly: false, sessions: 1, detailsRead: false },
      },
    });

    expect(writableFindings(sales)).toEqual([
      expect.objectContaining({
        blocks: true,
        message: expect.stringMatching(/could not read its filegroups/),
      }),
    ]);
  });
});

describe('runFinalLogBackup', () => {
  it('keeps the log backup job while it cannot take the final log backups', async () => {
    const server = await sql1();
    const source = server.source({
      databases: { Sales: { state: 'OFFLINE' } },
    });

    expect(await failureOf(finalLogBackup(server))).toContain(
      'Sales: It is OFFLINE',
    );
    expect(source.events).toEqual([]);
  });

  // A write once the final log has started may not be in it, and the
  // restore would finish without it.
  it('removes the log backup job, takes each final log backup, then fails a database written to since its started', async () => {
    const server = await sql1();
    const source = server.source({
      databases: {
        Sales: { readOnly: false, writtenAfterFinalLog: '2026-10-26T03:00:02' },
        Hr: { writtenAfterFinalLog: '2026-10-26T03:00:05' },
      },
    });

    const failure = await failureOf(finalLogBackup(server));

    expect(failure).toMatch(/Sales: .*2026-10-26T03:00:02Z/);
    expect(failure).not.toContain('Hr:');
    expect(source.events).toEqual([
      'remove log backup job',
      'final log of Sales',
      'final log of Hr',
      'check writes to Sales',
    ]);
  });

  // Its commit would come after the final log backup, and the restore would
  // roll it back. Without the job, the source would take no log backups
  // until a retry.
  it('keeps the log backup job and takes no final log backup while a transaction that wrote to a database is open, naming its sessions', async () => {
    const server = await sql1();
    const source = server.source({
      databases: {
        Sales: { readOnly: false, openWriteSessions: [53, 61] },
        Hr: { readOnly: false, sessions: 2 },
      },
    });

    expect(await failureOf(finalLogBackup(server))).toMatch(
      /Sales: .*53, 61.*keeps its log backup job/,
    );
    expect(source.events).toEqual([]);
  });

  // A write to a memory-optimized table is logged only at its commit, and
  // sys.dm_db_index_usage_stats leaves its indexes out, so neither check
  // sees it.
  it('keeps the log backup job and takes no final log backup while anything else is connected to a database with memory-optimized tables', async () => {
    const server = await sql1();
    const source = server.source({
      databases: {
        Sales: { readOnly: false, sessions: 1, memoryOptimized: true },
      },
    });

    expect(await failureOf(finalLogBackup(server))).toMatch(
      /Sales: .*memory-optimized/,
    );
    expect(source.events).toEqual([]);
  });

  it('takes no final log backup of a database with memory-optimized tables that a session connects to after the pre-flight', async () => {
    const server = await sql1();
    const source = server.source({
      databases: {
        Sales: {
          readOnly: false,
          memoryOptimized: true,
          sessionsAfterPreflight: 1,
        },
        Hr: { readOnly: true },
      },
    });

    expect(await failureOf(finalLogBackup(server))).toMatch(
      /Sales: .*memory-optimized.*already removed/,
    );
    expect(source.events).toEqual(['remove log backup job', 'final log of Hr']);
  });

  // A session that is only connected writes nothing.
  it('takes the final log backups while other sessions are only connected, warning of them, and still refuses one a transaction opened after the pre-flight wrote to', async () => {
    const server = await sql1();
    const source = server.source({
      databases: {
        Sales: {
          readOnly: false,
          openWriteSessions: [],
          openWriteSessionsAfterPreflight: [53],
        },
        Hr: { readOnly: false, sessions: 2 },
      },
    });

    const failure = await failureOf(finalLogBackup(server));

    expect(failure).toMatch(/Sales: .*53.*no log backups of it run/);
    expect(failure).toMatch(/Warning: Hr: .*2 other session/);
    expect(source.events).toEqual([
      'remove log backup job',
      'final log of Hr',
      'check writes to Hr',
    ]);
  });

  it('records the file of each final log backup it took, which the restore ends at', async () => {
    const server = await sql1();
    server.source();

    await finalLogBackup(server);

    expect(
      await loadFinalLogsOfRun(
        MIGRATION_ID,
        'sql1',
        rosterEntity('sql1', { path: 'mat-backs-up' }),
      ),
    ).toEqual({
      takenBy: 'mat',
      records: {
        Sales: {
          databaseName: 'Sales',
          fileName: 'Sales_20261026030000000_480_final.trn',
        },
        Hr: {
          databaseName: 'Hr',
          fileName: 'Hr_20261026030000000_480_final.trn',
        },
      },
    });
  });

  // A final log of a busy database once took longer than the minute a
  // query gets, and cancelling it failed the cutover.
  it('gives each final log backup as long as a full backup', async () => {
    const server = await sql1();
    server.source({ databases: { Sales: { finalLogMinutes: 30 } } });

    const { databases } = await finalLogBackup(server);

    expect(databases).toEqual([
      { databaseName: 'Sales', outcome: 'backed-up' },
      { databaseName: 'Hr', outcome: 'backed-up' },
    ]);
  });
});
