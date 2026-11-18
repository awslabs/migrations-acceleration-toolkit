/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IExecutionAsyncTaskState } from '../schema/execution-tasks.js';
import { OTHER_LOG_BACKUPS_STEP } from '../execution-runtime/backup-history-tsql-templates.js';
import { restoreLogsUntilStopped } from '../execution-runtime/log-restore-loop.js';
import {
  rosterEntity,
  saveWaveRoster,
} from '../execution-runtime/wave-roster-store.test-support.js';
import {
  saveDatabaseSettings,
  writeInventoryRevision,
} from './inventory-io.test-support.js';
import { createTaskStateStore } from './task-state-store.js';
import {
  startTask,
  taskCaller,
  TASK_CALLBACK,
  useTaskTestEnv,
} from './task-state-store.test-support.js';
import {
  deployInfrastructure,
  getDeployInfrastructureGuidance,
} from './deploy-infrastructure.js';
import {
  sqlServerCleanUp,
  sqlServerFinalLogBackup,
  sqlServerMigrateToCutover,
  sqlServerReadyToCutOver,
  sqlServerRetryStep,
  sqlServerSetUpServers,
  sqlServerStopApplications,
  sqlServerSwitchApplications,
} from './sqlserver-execution-tasks.js';

const caller = taskCaller({
  initDeploy: deployInfrastructure,
  deployGuidance: getDeployInfrastructureGuidance,
  initSetUp: sqlServerSetUpServers.init,
  guidanceSetUp: sqlServerSetUpServers.getGuidance,
  initReady: sqlServerReadyToCutOver.init,
  proceedReady: sqlServerReadyToCutOver.proceed,
  guidanceReady: sqlServerReadyToCutOver.getGuidance,
  initMigrate: sqlServerMigrateToCutover.init,
  guidanceMigrate: sqlServerMigrateToCutover.getGuidance,
  initRetry: sqlServerRetryStep.init,
  stateRetry: sqlServerRetryStep.getState,
  guidanceRetry: sqlServerRetryStep.getGuidance,
  guidanceFinalLogBackup: sqlServerFinalLogBackup.getGuidance,
  initStop: sqlServerStopApplications.init,
  guidanceStop: sqlServerStopApplications.getGuidance,
  initSwitch: sqlServerSwitchApplications.init,
  guidanceSwitch: sqlServerSwitchApplications.getGuidance,
  initCleanUp: sqlServerCleanUp.init,
  guidanceCleanUp: sqlServerCleanUp.getGuidance,
});

const migrationId = randomUUID();

async function seedWave(): Promise<void> {
  const record = (
    dbIdentifier: string,
    migrationDatabases: string[],
    overrides: Partial<IInventoryRecord> = {},
  ) => ({
    dbIdentifier,
    sourceEngine: 'sqlserver',
    targetAWSRegion: 'eu-west-1',
    recMigrationStrategy: 'native-backup-restore',
    migrationDatabases,
    ...overrides,
  });
  await writeInventoryRevision(migrationId, [
    record('sql1', ['Sales', 'Odd*Name']),
    record('sql_2', ['Hr']),
    record('sql3', ['Ops']),
    record('sql4', ['Billing']),
    record('sql5', ['Audit'], {
      targetAWSRegion: 'Europe (Ireland)',
      recMigrationStrategy: 'native-backup-restore-dms',
      recTargetPlatform: 'rds-custom',
    }),
  ] as IInventoryRecord[]);
  const targetAwsAccountId = '123456789012';
  await saveDatabaseSettings(migrationId, {
    sql1: {
      targetAwsAccountId,
      nativeBackup: { sourceBackupFolder: 'D:\\Backups' },
    },
    sql_2: { targetAwsAccountId, nativeBackup: { backupTo: 's3' } },
    sql3: {
      targetAwsAccountId,
      nativeBackup: {
        sourceBackupFolder: '/var/opt/mssql/backup',
        logBackupIntervalMinutes: 90,
      },
    },
    sql4: {
      executionMode: 'dba',
      targetAwsAccountId,
      nativeBackup: { sourceBackupFolder: '/var/opt/mssql/mat backups' },
    },
    sql5: { executionMode: 'dba' },
  });
}

/** Each server's part of a page, by its name as the page shows it. */
const sections = (markdown: string): Record<string, string> =>
  Object.fromEntries(
    markdown
      .split('\n### ')
      .slice(1)
      .map((section) => section.split('\n## ', 1)[0])
      .map((section) => [section.split(/ · |\n/, 1)[0], section]),
  );

/** The titles of a server's numbered steps. */
const steps = (section: string): string[] =>
  [...section.matchAll(/^\d+\. \*\*(.+?)\*\*/gm)].map(([, title]) => title);

describe('SQL Server pages', () => {
  useTaskTestEnv();

  beforeEach(seedWave);

  async function deployGuidance(entityIds: string[]): Promise<string> {
    const token = await startTask({ init: caller.initDeploy }, migrationId, {
      engine: 'sqlserver',
      entityIds,
    });
    return (await caller.deployGuidance({ token })).markdown;
  }

  async function guidance(
    page: 'SetUp' | 'Ready' | 'Migrate' | 'Stop' | 'Switch' | 'CleanUp',
    entityIds: string[],
  ): Promise<Record<string, string>> {
    const token = await startTask(
      { init: caller[`init${page}`] },
      migrationId,
      {
        entityIds,
      },
    );
    return sections((await caller[`guidance${page}`]({ token })).markdown);
  }

  it('sets up each server MAT backs up with its login, and an upload from its disk or a certificate for S3', async () => {
    const {
      sql1,
      'sql\\_2': toS3,
      sql3,
    } = await guidance('SetUp', ['sql1', 'sql_2', 'sql3']);

    expect(steps(sql1)[0]).toBe('Open its network paths.');
    expect(steps(sql1)).toContain(OTHER_LOG_BACKUPS_STEP);
    expect(sql1).toContain(
      '`sql1-landing-123456789012.s3.eu-west-1.amazonaws.com`',
    );
    expect(sql1).toContain('`sts.eu-west-1.amazonaws.com`');
    expect(sql1).toContain('SQL Server port');
    expect(sql1).toContain('mat_backup');
    expect(sql1).toContain('D:\\Backups\\mat-upload-sql1.cmd');
    expect(sql1).toContain('Odd\\*Name');
    expect(toS3).toContain('sql-2-source-db-credentials');
    expect(toS3).not.toContain('sql_2-');
    expect(toS3).toContain('AmazonRootCA1');
    expect(steps(sql3)).toContainEqual(
      expect.stringContaining('every 60 minutes'),
    );
  });

  it('has you check a server you back up yourself, and gives MAT no login on it', async () => {
    const { sql1, sql4 } = await guidance('SetUp', ['sql1', 'sql4']);

    expect(sql4).not.toContain('mat_backup');
    expect(sql4).not.toContain('SQL Server port');
    expect(sql4).not.toContain('put-secret-value');
    expect(steps(sql4)).toContainEqual(
      expect.stringMatching(/^Check that sql4 can be migrated/),
    );
    expect(sql4).toContain('df -h "/var/opt/mssql/mat backups"');
    expect(steps(sql1)).not.toContainEqual(
      expect.stringMatching(/^Check that sql1 can be migrated/),
    );
  });

  it('has the servers MAT restores checked for connections before their final log backups, and the others only stopped', async () => {
    const { sql1, sql4, sql5 } = await guidance('Stop', [
      'sql1',
      'sql4',
      'sql5',
    ]);

    expect(sql1).toContain('Sales, Odd\\*Name');
    const connectionCheck = expect.stringMatching(
      /^Check that nothing else is connected/,
    );
    expect(steps(sql1)).toContainEqual(connectionCheck);
    expect(steps(sql4)).toContainEqual(connectionCheck);
    expect(sql5).not.toContain('```');
  });

  it('switches every server MAT restores with its rows checked, and the others without', async () => {
    const {
      'sql\\_2': restored,
      sql4,
      sql5,
    } = await guidance('Switch', ['sql_2', 'sql4', 'sql5']);

    const rowCheck = expect.stringMatching(/^Check that every row arrived/);
    expect(steps(restored)).toContainEqual(rowCheck);
    expect(steps(sql4)).toContainEqual(rowCheck);
    expect(steps(sql5)).not.toContainEqual(rowCheck);
  });

  it("has each server's target found and its logins created before the downtime, through its own stacks", async () => {
    const { 'sql\\_2': restored } = await guidance('Ready', ['sql_2']);
    const { sql5 } = await guidance('Migrate', ['sql5']);

    const logins = expect.stringMatching(/^Create the logins/);
    expect(restored).toContain('sql-2-target-db-credentials');
    expect(steps(restored)).toContainEqual(logins);
    expect(steps(sql5)).toContainEqual(logins);
    expect(sql5).toContain('sql5-rds-custom');
    expect(sql5).not.toContain('target-db-credentials');
    expect(sql5).toContain('<region>');
  });

  it('lets the applications in on Deploy infrastructure, for a wave of servers migrated another way too', async () => {
    expect(await deployGuidance(['sql5'])).toContain('addIngressRule');
  });

  it('cleans up what MAT left on each server it restored, and only the migration stacks on one you migrated', async () => {
    const { sql1, sql3, sql4, sql5 } = await guidance('CleanUp', [
      'sql1',
      'sql3',
      'sql4',
      'sql5',
    ]);

    expect(sql1).toContain('mat_backup');
    expect(sql1).toContain('MAT upload sql1');
    expect(sql1).toContain('D:\\Backups\\Sales\\full');
    expect(sql3).toContain('mat-upload-sql3.sh');
    expect(sql4).not.toContain('mat_backup');
    expect(sql4).toContain('MAT log backups sql4');
    expect(sql4).toContain('/var/opt/mssql/mat backups/Billing/full');
    expect(sql5).not.toContain('mat_backup');
    expect(
      [...sql5.matchAll(/delete-stack .* --stack-name (\S+)/g)].map(
        ([, stackName]) => stackName,
      ),
    ).toEqual(['sql5-migration-sync', 'sql5-migration']);
  });

  // A log backup restores only on top of a full backup, so both are copied out.
  it("warns before each restored server's stack goes, with its backups to copy out of the bucket, and its local copies kept", async () => {
    const pages = await guidance('CleanUp', ['sql1', 'sql_2', 'sql3', 'sql5']);
    const copiedOut = (section: string) =>
      [
        ...section.matchAll(/aws s3 cp --recursive "(\S+)" "<destination>\//g),
      ].map(([, prefix]) => prefix);

    for (const [server, backups, local] of [
      [
        'sql1',
        's3://sql1-landing-123456789012/Sales/',
        'D:\\Backups\\Sales\\logs',
      ],
      ['sql\\_2', 's3://sql-2-landing-123456789012/Hr/', undefined],
      [
        'sql3',
        's3://sql3-landing-123456789012/Ops/',
        '/var/opt/mssql/backup/Ops/logs',
      ],
    ]) {
      const section = pages[server as string];
      expect(steps(section).slice(-2)).toEqual([
        expect.stringMatching(/^Copy out the backups you keep/),
        "Delete the migration's stack in AWS",
      ]);
      expect(copiedOut(section)).toEqual([backups]);
      if (local) expect(section).toContain(`\`${local}\``);
      else expect(section).not.toMatch(/rmdir|rm -r/);
    }
    expect(steps(pages.sql5)).not.toContainEqual(
      expect.stringMatching(/^Copy out/),
    );
  });

  it('says on Clean up what stays until then only of what the wave has', async () => {
    async function leftUntilCleanUp(entityIds: string[]): Promise<string> {
      const token = await startTask({ init: caller.initCleanUp }, migrationId, {
        entityIds,
      });
      const { markdown } = await caller.guidanceCleanUp({ token });
      return markdown.split('\n### ', 1)[0];
    }

    const toS3 = await leftUntilCleanUp(['sql_2']);
    const youBackUp = await leftUntilCleanUp(['sql4']);
    const anotherWay = await leftUntilCleanUp(['sql5']);

    expect(toS3).toContain("MAT's login");
    expect(toS3).toContain('the access key it wrote with');
    expect(toS3).not.toContain('backed up to disk');
    expect(youBackUp).not.toContain("MAT's login");
    expect(youBackUp).toMatch(/backed up to disk[^;]*until you remove them/);
    expect(anotherWay).toContain('mat-migration-executor-<project>');
    expect(anotherWay).not.toContain('landing bucket');
    expect(anotherWay).not.toContain('VPN');
  });

  it('leaves a moved server out of every page, and an excluded one out of all but Clean up', async () => {
    await saveWaveRoster(migrationId, undefined, [
      rosterEntity('sql1'),
      rosterEntity('sql_2', { state: 'excluded', movedOut: true }),
      rosterEntity('sql3', { state: 'excluded' }),
    ]);
    const servers = ['sql1', 'sql_2', 'sql3'];

    expect(Object.keys(await guidance('Stop', servers))).toEqual(['sql1']);
    expect(Object.keys(await guidance('CleanUp', servers))).toEqual([
      'sql1',
      'sql3',
    ]);
  });

  it('gives the set-up commands on a re-run only to the server that starts over, not to the one that finished', async () => {
    await saveWaveRoster(migrationId, undefined, [
      rosterEntity('sql1', {
        path: 'mat-backs-up',
        succeeded: [
          'sql-server-check-servers',
          'sql-server-full-backup',
          'sql-server-restore',
          'sql-server-restore-logs',
          'sql-server-final-log-backup',
          'sql-server-finish-restore',
        ],
      }),
      rosterEntity('sql3', { path: 'mat-backs-up' }),
    ]);

    expect(Object.keys(await guidance('SetUp', ['sql1', 'sql3']))).toEqual([
      'sql3',
    ]);
  });

  it('asks a retry page about the servers the step failed for, leaving the failure to the alert', async () => {
    const checked = ['sql-server-check-servers'];
    await saveWaveRoster(migrationId, undefined, [
      rosterEntity('sql1', {
        path: 'mat-backs-up',
        succeeded: checked,
        steps: { 'sql-server-full-backup': { status: 'failed', attempts: 1 } },
      }),
      rosterEntity('sql3', {
        path: 'mat-backs-up',
        succeeded: [...checked, 'sql-server-full-backup'],
      }),
    ]);
    const token = await startTask({ init: caller.initRetry }, migrationId, {
      entityIds: ['sql1', 'sql3'],
      failure: 'sql1: Sales: disk full',
      retriedStep: 'fullBackup',
    });

    const { entities } = await caller.stateRetry({ token });
    const { markdown } = await caller.guidanceRetry({ token });

    expect(entities?.sql1?.applies).toBe(true);
    expect(entities?.sql3?.applies).toBe(false);
    expect(markdown).not.toContain('disk full');
  });

  it("offers to upload the final log backups that wait on a server's disk", async () => {
    const token = 'final-log-backup';
    const store = createTaskStateStore<IExecutionAsyncTaskState>(
      'sql-server-final-log-backup',
    );
    await store.ensureTasksDir();
    await store.writeTaskState(token, {
      migrationId,
      entityIds: ['sql1', 'sql_2'],
      callback: TASK_CALLBACK,
      createdAt: new Date().toISOString(),
      status: 'completed',
    });

    const { markdown } = await caller.guidanceFinalLogBackup({ token });

    expect(markdown).toContain('"D:\\Backups\\mat-upload-sql1.cmd"');
    expect(markdown).not.toContain('mat-upload-sql-2');
    expect(markdown).not.toContain('Nothing to do');
  });

  it("stops its wave's log restores when you proceed to cut over", async () => {
    const token = await startTask({ init: caller.initReady }, migrationId, {
      waveId: 'wave-1',
      entityIds: ['sql1'],
    });
    await caller.proceedReady({ token });

    await expect(
      restoreLogsUntilStopped(
        migrationId,
        { dbIdentifier: 'sql1' } as IInventoryRecord,
        {
          waveId: 'wave-1',
          signal: new AbortController().signal,
          entity: rosterEntity('sql1'),
        },
      ),
    ).resolves.toHaveProperty('stoppedAt');
  });

  it("deploys each server's stacks, and connects MAT on a laptop through a VPN to each database it restores", async () => {
    const markdown = await deployGuidance(['sql1', 'sql5']);

    expect(markdown).toContain('aws acm import-certificate --region eu-west-1');
    expect(markdown).toContain('-c clientVpnCertificateArn=<certificate ARN>');
    expect(markdown).toContain('export-client-vpn-client-configuration');
    expect(markdown).toContain('`<project>-rds-custom`');
  });

  it("peers MAT running in AWS with each server's VPC, with no VPN to set up or remove", async () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');

    const deploy = await deployGuidance(['sql1', 'sql5']);
    const { sql1, sql5 } = await guidance('CleanUp', ['sql1', 'sql5']);

    expect(
      deploy.match(/^2\. \*\*Let MAT reach its database\*\*/gm),
    ).toHaveLength(1);
    expect(deploy).not.toContain('clientVpnCertificateArn');
    expect(deploy).not.toContain('openssl');
    expect(sql1).toContain('delete-vpc-peering-connection');
    expect(sql5).not.toContain('delete-vpc-peering-connection');
  });
});
