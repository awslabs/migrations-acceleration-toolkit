/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { IInventoryRecord } from '../schema/inventory.js';
import type { IExecutionAsyncTaskState } from '../schema/execution-tasks.js';
import { OTHER_LOG_BACKUPS_STEP } from './sqlserver-step-titles.js';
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
  sqlServerCheckServers,
  sqlServerCleanUp,
  sqlServerConnectToTarget,
  sqlServerFinalLogBackup,
  sqlServerFinishRestore,
  sqlServerFullBackup,
  sqlServerMigrateToCutover,
  sqlServerPrepareRds,
  sqlServerReadyToCutOver,
  sqlServerRestore,
  sqlServerRestoreLogs,
  sqlServerRetryStep,
  sqlServerSetUpServers,
  sqlServerStopApplications,
  sqlServerSwitchApplications,
} from './sqlserver-execution-tasks.js';

const caller = taskCaller({
  initDeploy: deployInfrastructure,
  deployGuidance: getDeployInfrastructureGuidance,
  initConnect: sqlServerConnectToTarget.init,
  guidanceConnect: sqlServerConnectToTarget.getGuidance,
  initSetUp: sqlServerSetUpServers.init,
  guidanceSetUp: sqlServerSetUpServers.getGuidance,
  initReady: sqlServerReadyToCutOver.init,
  proceedReady: sqlServerReadyToCutOver.proceed,
  guidanceReady: sqlServerReadyToCutOver.getGuidance,
  initMigrate: sqlServerMigrateToCutover.init,
  guidanceMigrate: sqlServerMigrateToCutover.getGuidance,
  initPrepare: sqlServerPrepareRds.init,
  guidancePrepare: sqlServerPrepareRds.getGuidance,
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
    record('sql6', ['Crm'], { recTargetPlatform: 'ec2' }),
    record('sql7', ['Stock'], { recTargetPlatform: 'rds-custom' }),
  ] as IInventoryRecord[]);
  const targetAwsAccountId = '123456789012';
  await saveDatabaseSettings(migrationId, {
    sql1: {
      targetAwsAccountId,
      targetVpcCidr: '10.1.0.0/16',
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
    sql6: { targetAwsAccountId },
    sql7: { targetAwsAccountId, targetVpcCidr: '10.7.0.0/16' },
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

  type Page =
    | 'Connect'
    | 'SetUp'
    | 'Ready'
    | 'Migrate'
    | 'Prepare'
    | 'Stop'
    | 'Switch'
    | 'CleanUp';

  async function pageMarkdown(
    page: Page,
    entityIds: string[],
  ): Promise<string> {
    const token = await startTask(
      { init: caller[`init${page}`] },
      migrationId,
      {
        entityIds,
      },
    );
    return (await caller[`guidance${page}`]({ token })).markdown;
  }

  async function guidance(
    page: Page,
    entityIds: string[],
  ): Promise<Record<string, string>> {
    return sections(await pageMarkdown(page, entityIds));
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

  it('has the servers MAT restores checked for connections before their final log backups, and every server its jobs disabled', async () => {
    const { sql1, sql4, sql5 } = await guidance('Stop', [
      'sql1',
      'sql4',
      'sql5',
    ]);

    expect(sql1).toContain('Sales, Odd\\*Name');
    const connectionCheck = expect.stringMatching(
      /^Close what could still write/,
    );
    expect(steps(sql1)).toContainEqual(connectionCheck);
    expect(steps(sql4)).toContainEqual(connectionCheck);
    expect(sql5).not.toContain('```');
    for (const server of [sql1, sql4, sql5]) {
      expect(steps(server)).toContainEqual(
        expect.stringMatching(/^Disable .*SQL Server Agent jobs/),
      );
    }
  });

  // Nothing refuses a write once MAT's check after the final log backups has
  // run, so the page must not promise that MAT catches it.
  it('has every write closed before the final log backups, as a write after MAT checks for them is not caught', async () => {
    const markdown = await pageMarkdown('Stop', ['sql1']);

    expect(markdown).toContain('Close everything that can write');
    expect(markdown.split('Click **Proceed**')[1]).toMatch(
      /write after that check is not caught/,
    );
  });

  it('switches every server MAT restores with its rows checked, and the others without', async () => {
    const {
      'sql\\_2': restored,
      sql4,
      sql5,
    } = await guidance('Switch', ['sql_2', 'sql4', 'sql5']);

    const rowCheck = expect.stringMatching(/^Check that every row arrived/);
    const enableJobs = expect.stringMatching(
      /^Enable the SQL Server Agent jobs/,
    );
    expect(steps(restored)).toContainEqual(rowCheck);
    expect(steps(sql4)).toContainEqual(rowCheck);
    expect(steps(sql5)).not.toContainEqual(rowCheck);
    for (const server of [restored, sql4, sql5]) {
      expect(steps(server)).toContainEqual(enableJobs);
    }
  });

  it("points the applications at each server's database in AWS by its address, on the step itself", async () => {
    const { 'sql\\_2': onRds, sql6: onEc2 } = await guidance('Switch', [
      'sql_2',
      'sql6',
    ]);
    const pointStep = (section: string) =>
      /^\d+\. \*\*Point the applications at[\s\S]*?```\n\n/m.exec(
        section,
      )?.[0] ?? '';

    expect(pointStep(onRds)).toContain(
      "OutputKey=='EndpointAddress' || OutputKey=='EndpointPort'",
    );
    expect(pointStep(onEc2)).toContain("OutputKey=='PrivateIp'");
    for (const step of [pointStep(onRds), pointStep(onEc2)]) {
      expect(step).not.toContain('secretsmanager');
      expect(step).not.toContain(`**Prepare RDS for the applications**`);
    }
  });

  it('on a rollback, turns the jobs in AWS off again and those disabled on the source back on, on every path', async () => {
    for (const entityIds of [['sql_2'], ['sql4'], ['sql5']]) {
      const rollback = (await pageMarkdown('Switch', entityIds)).split(
        '## To roll back',
      )[1];
      expect(rollback, entityIds[0]).toMatch(/^\d+\. Disable the jobs/m);
      expect(rollback, entityIds[0]).toMatch(
        /^\d+\. Enable again, on each source server, only the .*jobs you disabled on \*\*Stop the applications\*\*/m,
      );
    }
  });

  it('gives each server on Prepare RDS for the applications its steps in full, one action each, in its own section, and leaves them off Ready to cut over and Migrate up to the cutover', async () => {
    const markdown = await pageMarkdown('Prepare', ['sql_2', 'sql5', 'sql6']);
    const ready = await pageMarkdown('Ready', ['sql_2']);
    const migrate = await pageMarkdown('Migrate', ['sql5']);

    expect(markdown.split('\n### ', 1)[0]).not.toContain('\n## ');
    const servers = Object.values(sections(markdown));
    expect(servers).toHaveLength(3);
    for (const server of servers) {
      expect(steps(server)).toEqual([
        expect.stringMatching(/^Find the database's address/),
        expect.stringMatching(/^Create `sp_help_revlogin`/),
        expect.stringMatching(/^Export .*'s logins/),
        expect.stringMatching(/^Keep the statements/),
        expect.stringMatching(/^Run those statements/),
        expect.stringMatching(/^List .*SQL Server Agent jobs/),
        expect.stringMatching(/^Recreate the jobs/),
        expect.stringMatching(/^Recreate the linked servers/),
        expect.stringMatching(/^Recreate the Database Mail profiles/),
      ]);
      expect(server).toContain('sp_help_revlogin');
      expect(server).toContain('@enabled=0');
      expect(server).toContain('msdb.dbo.sysjobs');
    }
    for (const page of [ready, migrate]) {
      expect(page).not.toMatch(/sp_help_revlogin|sysjobs/);
    }
  });

  it('names other steps and sections by their titles alone, on every page', async () => {
    const servers = ['sql1', 'sql_2', 'sql4', 'sql5'];
    const pages: string[] = [await deployGuidance(servers)];
    for (const page of [
      'SetUp',
      'Prepare',
      'Ready',
      'Migrate',
      'Stop',
      'Switch',
      'CleanUp',
    ] as const) {
      pages.push(await pageMarkdown(page, servers));
    }

    for (const markdown of pages) {
      expect(markdown).not.toMatch(/\*\* above\b|above says/);
    }
  });

  it("finds each server's database in AWS, and its admin login, from its own platform's stack", async () => {
    const {
      'sql\\_2': onRds,
      sql5: onRdsCustom,
      sql6: onEc2,
    } = await guidance('Prepare', ['sql_2', 'sql5', 'sql6']);
    const findStep = (section: string) => section.split(/\n2\. /, 1)[0];

    expect(findStep(onRds)).toContain('--stack-name sql-2-rds ');
    expect(findStep(onRds)).toContain(
      '--secret-id sql-2-target-db-credentials',
    );
    expect(findStep(onRdsCustom)).toContain('--stack-name sql5-rds-custom ');
    expect(findStep(onRdsCustom)).toContain('masterUsername');
    expect(findStep(onRdsCustom)).not.toContain('target-db-credentials');
    expect(findStep(onEc2)).toContain("OutputKey=='PrivateIp'");
    expect(findStep(onEc2)).not.toContain('target-db-credentials');
  });

  it('says what differs on RDS only in the sections of the servers on RDS', async () => {
    const { 'sql\\_2': onRds, sql5: onRdsCustom } = await guidance('Prepare', [
      'sql_2',
      'sql5',
    ]);

    for (const onlyOnRds of [
      'sysadmin',
      'AWS Managed Microsoft AD',
      '@owner_login_name',
      'Appendix.SQLServer.CommonDBATasks.Agent.html',
      'SQLServer.DBMail.html',
    ]) {
      expect(onRds).toContain(onlyOnRds);
      expect(onRdsCustom).not.toContain(onlyOnRds);
    }
  });

  // A server joins the roster as its first page opens, as on the waves the
  // workflow runs.
  it('sends the native servers on from Prepare RDS for the applications to Ready to cut over, and the others to Stop the applications once the native servers are ready', async () => {
    const proceedOf = async (entityIds: string[]) =>
      (await pageMarkdown('Prepare', entityIds)).split('Click **Proceed**')[1];

    const otherAlone = await proceedOf(['sql5']);
    const native = await proceedOf(['sql_2']);
    const otherBesideNative = await proceedOf(['sql5']);

    expect(native).toContain('**Ready to cut over**');
    expect(native).not.toContain('**Stop the applications**');
    expect(otherAlone).toContain('**Stop the applications**');
    expect(otherAlone).not.toContain('**Ready to cut over**');
    expect(otherBesideNative).toMatch(
      /\*\*Stop the applications\*\*.*\*\*Ready to cut over\*\*/,
    );

    await saveWaveRoster(migrationId, undefined, [
      rosterEntity('sql_2', { path: 'mat-backs-up', state: 'excluded' }),
      rosterEntity('sql5', { path: 'other' }),
    ]);
    expect(await proceedOf(['sql5'])).not.toContain('**Ready to cut over**');
  });

  it('holds Ready to cut over back while the servers migrated another way are still to proceed on Prepare RDS for the applications', async () => {
    const readyProceed = async (otherServerSteps: string[]) => {
      await saveWaveRoster(migrationId, undefined, [
        rosterEntity('sql_2', { path: 'mat-backs-up' }),
        rosterEntity('sql5', { path: 'other', succeeded: otherServerSteps }),
      ]);
      return (await pageMarkdown('Ready', ['sql_2'])).split(
        'Click **Proceed**',
      )[1];
    };

    expect(await readyProceed([])).toContain(
      '**Prepare RDS for the applications**',
    );
    expect(await readyProceed(['sql-server-prepare-rds'])).not.toContain(
      '**Prepare RDS for the applications**',
    );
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

  // The one MAT step that runs beside steps of yours.
  it('sends you to the task board from Restore the log backups, and from no other MAT step', async () => {
    const matSteps = {
      'sql-server-check-servers': sqlServerCheckServers,
      'sql-server-full-backup': sqlServerFullBackup,
      'sql-server-restore': sqlServerRestore,
      'sql-server-restore-logs': sqlServerRestoreLogs,
      'sql-server-final-log-backup': sqlServerFinalLogBackup,
      'sql-server-finish-restore': sqlServerFinishRestore,
    };
    const pointingToTheBoard: string[] = [];
    for (const [prefix, task] of Object.entries(matSteps)) {
      const token = randomUUID();
      const store = createTaskStateStore<IExecutionAsyncTaskState>(prefix);
      await store.ensureTasksDir();
      await store.writeTaskState(token, {
        migrationId,
        entityIds: ['sql1'],
        callback: TASK_CALLBACK,
        createdAt: new Date().toISOString(),
        status: 'completed',
      });
      const { markdown } = await taskCaller({
        guidance: task.getGuidance,
      }).guidance({ token });
      if (markdown.includes('**Requires action**')) {
        pointingToTheBoard.push(prefix);
      }
    }

    expect(pointingToTheBoard).toEqual(['sql-server-restore-logs']);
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

  it("deploys each server's stacks with its VPN, and connects MAT on a laptop through it on its own step", async () => {
    const markdown = await deployGuidance(['sql1', 'sql5']);
    const { sql1 } = await guidance('Connect', ['sql1']);

    expect(markdown).toContain('aws acm import-certificate --region eu-west-1');
    expect(markdown).toContain('-c clientVpnCertificateArn=<certificate ARN>');
    expect(markdown).toContain('`<project>-rds-custom`');
    expect(markdown).not.toContain('export-client-vpn-client-configuration');
    expect(
      markdown.split('\n').find((line) => line.startsWith('Click **Proceed**')),
    ).toContain('**Connect MAT to the target VPC**');
    expect(await deployGuidance(['sql5'])).not.toContain(
      'Connect MAT to the target VPC',
    );
    expect(sql1).toContain('export-client-vpn-client-configuration');
    expect(sql1).not.toContain('vpc-peering');
    const lines = sql1.split('\n');
    const restricted = lines.findIndex((line) => line.startsWith('chmod 600 '));
    expect(restricted).toBeGreaterThan(-1);
    expect(restricted).toBeLessThan(
      lines.findIndex((line) => line.includes('client.key')),
    );
  });

  function stubMatInAws(region = 'us-west-2'): void {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    vi.stubEnv('AWS_REGION', region);
    vi.stubEnv('MAT_AWS_ACCOUNT_ID', '444455556666');
    vi.stubEnv('MAT_VPC_CIDR', '10.0.0.0/16');
    vi.stubEnv('MAT_VPC_ID', 'vpc-0123456789abcdef0');
  }

  async function awsPages(entityIds: string[]) {
    const deployPage = await deployGuidance(entityIds);
    const [deploying, rollingBack] = deployPage.split(
      '\n## Roll back the deployment\n',
    );
    const token = await startTask({ init: caller.initCleanUp }, migrationId, {
      entityIds,
    });
    const { markdown: cleanUp } = await caller.guidanceCleanUp({ token });
    const connectToken = await startTask(
      { init: caller.initConnect },
      migrationId,
      { entityIds },
    );
    const { markdown: connecting } = await caller.guidanceConnect({
      token: connectToken,
    });
    const [connectingSteps, undoing = ''] = connecting.split(
      '\n## Undo the connection\n',
    );
    return {
      deployPage,
      deploying,
      connecting,
      connected: sections(connectingSteps),
      undone: sections(undoing),
      rolledBack: sections(rollingBack),
      cleanedUp: sections(cleanUp),
      cleanUpLead: cleanUp.split('\n### ', 1)[0],
    };
  }

  /** The EC2 and CloudFormation commands of a section's code blocks, by the account the text before each says to use. */
  const awsCommandsByAccount = (section: string) => {
    const commands = { mat: [] as string[], target: [] as string[] };
    let last: keyof typeof commands | undefined;
    for (const [, intro, code] of section.matchAll(
      /([^\n]*)\n\n```bash[^\n]*\n([\s\S]*?)\n```/g,
    )) {
      const account = /credentials for MAT's account/i.test(intro)
        ? 'mat'
        : /credentials for the target account/i.test(intro)
          ? 'target'
          : /the same credentials/i.test(intro)
            ? last
            : undefined;
      last = account;
      if (account) {
        commands[account].push(
          ...code
            .split('\n')
            .filter((line) => /aws (ec2|cloudformation) /.test(line)),
        );
      }
    }
    return commands;
  };

  it("peers MAT running in AWS with each server's VPC it restores, and undoes it by removing the routes, then the peering, on the same page", async () => {
    stubMatInAws();

    const {
      deployPage,
      deploying,
      connecting,
      connected,
      undone,
      rolledBack,
      cleanedUp,
    } = await awsPages(['sql1', 'sql5']);

    const inOrder = (section: string, commands: string[]) =>
      commands.map((command) => section.indexOf(command));
    const deploySteps = inOrder(connected.sql1, [
      'describe-stacks --region eu-west-1 --stack-name sql1-network',
      'create-vpc-peering-connection',
      'accept-vpc-peering-connection',
      'describe-route-tables --region us-west-2',
      'create-route --region us-west-2',
      'describe-route-tables --region eu-west-1',
      'create-route --region eu-west-1',
      'describe-vpc-peering-connections --region eu-west-1 --vpc-peering-connection-ids',
    ]);

    expect(deploySteps).not.toContain(-1);
    expect(deploySteps).toEqual([...deploySteps].sort((a, b) => a - b));
    expect(steps(connected.sql5)).toEqual([]);
    expect(deploying).not.toContain('vpc-peering');
    expect(deployPage).toContain('**Connect MAT to the target VPC**');
    for (const removal of [undone.sql1, cleanedUp.sql1]) {
      expect(removal.lastIndexOf('delete-route')).toBeLessThan(
        removal.indexOf('delete-vpc-peering-connection'),
      );
    }
    expect(undone.sql5).toBeUndefined();
    expect(rolledBack.sql1).not.toContain('vpc-peering');
    expect(
      cleanedUp.sql1
        .split('\n')
        .find((line) => line.includes('Name=tag:Name,Values=mat-sql1')),
    ).toContain('pending-acceptance');
    expect(connecting).toContain('--peer-region us-west-2');
    expect(deploying).not.toContain('clientVpnCertificateArn');
    expect(deploying).not.toContain('openssl');
    expect(cleanedUp.sql5).not.toContain('vpc-peering');
  });

  it("runs each account's commands in its own Region, routing each side to the other's range", async () => {
    stubMatInAws();

    const { connected, undone, cleanedUp } = await awsPages(['sql1']);
    const { mat, target } = awsCommandsByAccount(
      [connected.sql1, undone.sql1, cleanedUp.sql1].join('\n'),
    );
    const notIn = (commands: string[], text: string) =>
      commands.filter((command) => !command.includes(text));
    const routes = (commands: string[]) =>
      commands.filter((command) => command.includes('-route '));

    expect(mat.length).toBeGreaterThan(0);
    expect(target.length).toBeGreaterThan(0);
    expect(notIn(mat, '--region us-west-2 ')).toEqual([]);
    expect(notIn(target, '--region eu-west-1 ')).toEqual([]);
    expect(notIn(routes(mat), '--destination-cidr-block 10.1.0.0/16')).toEqual(
      [],
    );
    expect(
      notIn(routes(target), '--destination-cidr-block 10.0.0.0/16'),
    ).toEqual([]);
  });

  it("finds a server's peering to remove by what only it has, MAT's VPC and its name, and names MAT's Region only when it is another", async () => {
    stubMatInAws('eu-west-1');

    const { connecting, cleanedUp } = await awsPages(['sql1']);
    const lookups = [connecting, cleanedUp.sql1]
      .join('\n')
      .split('\n')
      .filter((line) =>
        line.startsWith('aws ec2 describe-vpc-peering-connections'),
      )
      .filter((line) => line.includes('--filters'));

    expect(lookups.length).toBeGreaterThan(0);
    expect(
      lookups.filter(
        (line) =>
          !line.includes('Name=tag:Name,Values=mat-sql1') ||
          !line.includes(
            'accepter-vpc-info.vpc-id,Values=vpc-0123456789abcdef0',
          ),
      ),
    ).toEqual([]);
    expect(connecting).not.toContain('--peer-region');
  });

  it("names the problem instead of giving peering commands when MAT's deployment doesn't say which VPC is MAT's", async () => {
    stubMatInAws();
    vi.stubEnv('MAT_VPC_ID', '');

    const { connected, rolledBack, cleanedUp, cleanUpLead } = await awsPages([
      'sql1',
    ]);
    const pages = [connected.sql1, rolledBack.sql1, cleanedUp.sql1].join('\n');

    expect(pages).not.toContain('vpc-peering');
    expect(connected.sql1).toContain('`MAT_VPC_ID`');
    expect(cleanUpLead).toContain('`MAT_VPC_ID`');
  });

  it('leaves the peering to you for a server on RDS Custom, and gives its removal with the peering to fill in', async () => {
    stubMatInAws();

    const { connected, undone, cleanedUp } = await awsPages(['sql7']);

    expect(connected.sql7).toContain('**Let MAT reach its database**');
    expect(connected.sql7).not.toContain('vpc-peering');
    for (const removal of [undone.sql7, cleanedUp.sql7]) {
      expect(removal).toContain(
        '--vpc-peering-connection-id <peering connection ID>',
      );
    }
  });

  it("still gives the peering commands when MAT can't look up its own account, with the account to fill in", async () => {
    stubMatInAws();
    vi.stubEnv('MAT_AWS_ACCOUNT_ID', 'not-an-account');

    const { connected } = await awsPages(['sql1']);

    expect(connected.sql1).toContain('accept-vpc-peering-connection');
    expect(connected.sql1).toContain('MAT\\_AWS\\_ACCOUNT\\_ID');
    expect(connected.sql1).toContain('--peer-owner-id <MAT account>');
  });
});
