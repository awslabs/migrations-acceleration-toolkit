/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SQLSERVER_NATIVE_BACKUP_RESTORE } from '../assessment-workflows/types.js';
import {
  BACKUP_PLAN,
  S3_BACKUP_PLAN,
} from '../execution-runtime/native-backup-plan.test-support.js';
import { findEditPlaceholders } from '../schema/guidance-code-fence.js';
import {
  ACCOUNT_PLACEHOLDER,
  REGION_PLACEHOLDER,
} from '../schema/execution-settings.js';
import {
  manualFinalLogBackupSection,
  manualFullBackupSection,
  finalLogUploadSection,
} from './sqlserver-backup-guidance.js';
import {
  backupsToKeepStep,
  cleanUpSection,
} from './sqlserver-clean-up-guidance.js';
import {
  connectServerSection,
  undoConnectionSection,
} from './sqlserver-connect-guidance.js';
import {
  prepareRdsSection,
  stopApplicationsSection,
  switchApplicationsSection,
} from './sqlserver-cutover-guidance.js';
import {
  applicationsAccessItem,
  clientVpnCertificateItem,
  clientVpnCertificateRemoval,
  deployServerSection,
  matNetworkPathsSection,
  rollbackDeploymentSection,
} from './sqlserver-deploy-guidance.js';
import type { IWave, IWaveServer } from './sqlserver-guidance-wave.js';
import {
  otherStrategyFinishSection,
  otherStrategyToCutoverSection,
} from './sqlserver-other-strategy-guidance.js';
import { setUpServerSection } from './sqlserver-set-up-guidance.js';

/** A code block, indented or not, with its indent, the words after its language and its code. */
const FENCE = /^( *)```\w+(.*)\n([\s\S]*?)\n\1```/gm;

const SERVER: IWaveServer = {
  serverName: 'SQL1',
  backedUpByMat: true,
  usesNativeBackup: true,
  targetPlatform: 'rds',
  targetMajorVersion: 16,
  accountId: '123456789012',
  region: 'us-east-1',
  plan: BACKUP_PLAN,
};

describe('a server page', () => {
  beforeEach(() => {
    vi.stubEnv('AWS_DEPLOYMENT', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses a region or project name that would break its commands', () => {
    expect(() =>
      rollbackDeploymentSection({ ...SERVER, region: 'us-east-1; rm -rf ~' }),
    ).toThrow('region "us-east-1; rm -rf ~"');
    expect(() =>
      rollbackDeploymentSection({
        ...SERVER,
        plan: { ...BACKUP_PLAN, projectName: '$(touch x)' },
      }),
    ).toThrow('projectName "$(touch x)"');
    expect(() =>
      cleanUpSection({ ...SERVER, region: 'us-east-1; rm -rf ~' }),
    ).toThrow('region "us-east-1; rm -rf ~"');
  });

  // Straight to S3, so nothing else in the step checks the plan.
  it('refuses a database or bucket name that would break out of the commands copying the backups out', () => {
    const databaseName = 'Sales" "s3://elsewhere';

    expect(() =>
      backupsToKeepStep({
        ...SERVER,
        plan: { ...S3_BACKUP_PLAN, databaseNames: [databaseName] },
      }),
    ).toThrow(`"${databaseName}"`);
    expect(() =>
      backupsToKeepStep({
        ...SERVER,
        plan: { ...S3_BACKUP_PLAN, bucketName: 'sql1 landing' },
      }),
    ).toThrow('"sql1 landing"');
  });

  it("never puts a server's name, which the inventory gives, in its peering commands", () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    vi.stubEnv('MAT_VPC_ID', 'vpc-0123456789abcdef0');
    const server: IWaveServer = {
      ...SERVER,
      serverName: 'db"; touch /tmp/PWNED; echo "',
      migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
    };
    const commands = [
      connectServerSection(server),
      undoConnectionSection({ servers: [server] }),
      rollbackDeploymentSection(server),
      cleanUpSection(server),
    ]
      .flatMap((markdown) => [...markdown.matchAll(FENCE)])
      .map(([, , , code]) => code);

    expect(commands.join('\n')).toContain('vpc-peering');
    expect(commands.filter((code) => code.includes('PWNED'))).toEqual([]);
  });

  it('refuses a target VPC range that would break out of the note for a server peered by hand', () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    const targetVpcCidr = '10.3.0.0/16` [x](https://example.com)';

    expect(() =>
      connectServerSection({
        ...SERVER,
        migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
        targetPlatform: 'ec2',
        targetVpcCidr,
      }),
    ).toThrow(`target VPC range "${targetVpcCidr}"`);
  });

  it("gives MAT on a laptop nothing to undo, as each server's VPN goes with its stacks", () => {
    expect(
      undoConnectionSection({
        servers: [
          { ...SERVER, migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE },
        ],
      }),
    ).toBe('');
  });

  describe('for MAT in AWS', () => {
    const onRds: IWaveServer = {
      ...SERVER,
      migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
    };
    const onEc2: IWaveServer = { ...onRds, targetPlatform: 'ec2' };

    beforeEach(() => {
      vi.stubEnv('AWS_DEPLOYMENT', '1');
      vi.stubEnv('MAT_VPC_ID', 'vpc-0123456789abcdef0');
    });

    it('gives peering commands only for an RDS target, whose subnets they route, and has an EC2 target its peering undone on the step that connects it, not on the rollback', () => {
      expect(connectServerSection(onRds)).toContain('vpc-peering');
      expect(connectServerSection(onEc2)).not.toContain('vpc-peering');
      expect(connectServerSection(onEc2)).toContain(
        '**Let MAT reach its database**',
      );
      expect(rollbackDeploymentSection(onEc2)).not.toContain('peering');
      expect(undoConnectionSection({ servers: [onEc2] })).toContain(
        '**Remove the peering between',
      );
      expect(cleanUpSection(onEc2)).toContain(
        'delete-vpc-peering-connection --region us-east-1 --vpc-peering-connection-id <peering connection ID>',
      );
    });

    it("names in MAT's network paths only the steps and databases the wave's servers have", () => {
      const paths = (...servers: IWaveServer[]) =>
        matNetworkPathsSection({ servers });

      expect(paths(onRds)).toContain('**Check the peering is active**');
      expect(paths(onRds)).not.toContain('**Let MAT reach its database**');
      expect(paths(onEc2)).toContain('**To the EC2 instance**');
      expect(paths(onEc2)).toContain('**Let MAT reach its database**');
      expect(paths(onEc2)).not.toContain('**Check the peering is active**');
      expect(paths(onRds, onEc2)).toContain('**To RDS or the EC2 instance**');
      expect(paths(onRds, onEc2)).toContain('**Check the peering is active**');
      expect(paths(onRds, onEc2)).toContain('**Let MAT reach its database**');

      vi.stubEnv('MAT_VPC_ID', '');
      const withoutVpcId = paths(onRds, onEc2);

      expect(withoutVpcId).not.toContain('**Check the peering is active**');
      expect(withoutVpcId).toContain('**Let MAT reach its database**');
      expect(withoutVpcId).toContain(
        "For a server on RDS, MAT gives no peering steps until it is redeployed: see **MAT can't give the peering commands**",
      );
    });
  });

  it("gives no peering commands with a VPC ID or range, MAT's or the target's, that would break them", () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    vi.stubEnv('MAT_VPC_ID', 'vpc-12345678; touch x');
    const server: IWaveServer = {
      ...SERVER,
      migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
    };
    const matVpc = {
      accountId: '444455556666',
      region: 'us-west-2',
      cidr: '10.0.0.0/16',
      vpcId: 'vpc-0123456789abcdef0',
    };

    expect(connectServerSection(server)).not.toContain('```');
    expect(() =>
      connectServerSection({
        ...server,
        matVpc: { ...matVpc, cidr: '10.0.0.0/16\n' },
      }),
    ).toThrow('MAT cannot use its own VPC range');
    expect(() =>
      connectServerSection({
        ...server,
        matVpc,
        targetVpcCidr: '10.1.0.0/16\n',
      }),
    ).toThrow('target VPC range');
  });

  it('refuses a VPN range that would break out of its text', () => {
    const vpnClientCidr = '10.0.0.0/22` [x](https://example.com)';

    expect(() => deployServerSection({ ...SERVER, vpnClientCidr })).toThrow(
      `VPN range "${vpnClientCidr}"`,
    );
  });

  it('has the free space of a Windows folder on a share checked too', () => {
    const section = setUpServerSection({
      ...SERVER,
      backedUpByMat: false,
      plan: { ...BACKUP_PLAN, backupFolder: '\\\\nas01\\sqlbackups' },
    });

    expect(section).toContain('`dir "\\\\nas01\\sqlbackups"`');
    expect(section).not.toContain('fsutil');
  });

  it('cleans up with the database names escaped, and no database steps for a server without any', () => {
    const plan = { ...BACKUP_PLAN, databaseNames: ['_staging'] };

    expect(cleanUpSection({ ...SERVER, plan })).toContain(
      'switched \\_staging to the FULL recovery model',
    );
    const withoutDatabases = cleanUpSection({
      ...SERVER,
      plan: { ...plan, databaseNames: [] },
    });
    expect(withoutDatabases).not.toMatch(/```\w+.*\n+```/);
    expect(withoutDatabases).not.toContain('SIMPLE');
  });
});

describe("a page's code blocks", () => {
  const SERVERS: IWaveServer[] = [
    { ...SERVER, migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE },
    {
      ...SERVER,
      backedUpByMat: false,
      targetPlatform: 'ec2',
      plan: { ...BACKUP_PLAN, backupFolder: '/var/opt/mssql/backup' },
    },
    { ...SERVER, plan: S3_BACKUP_PLAN },
    {
      ...SERVER,
      backedUpByMat: false,
      usesNativeBackup: false,
      migrationStrategy: 'native-backup-restore-dms',
    },
  ];
  const SERVER_SECTIONS = {
    setUpServerSection,
    deployServerSection,
    connectServerSection,
    rollbackDeploymentSection,
    manualFullBackupSection,
    manualFinalLogBackupSection,
    stopApplicationsSection,
    prepareRdsSection,
    switchApplicationsSection,
    otherStrategyToCutoverSection,
    otherStrategyFinishSection,
    cleanUpSection,
  };
  const WAVE_SECTIONS = {
    clientVpnCertificateItem,
    clientVpnCertificateRemoval,
    finalLogUploadSection: (wave: IWave) => finalLogUploadSection(wave, 'now'),
    undoConnectionSection,
    applicationsAccessItem,
  };
  const PLACEHOLDER = /<[A-Za-z][\w ]*>/g;

  /** A tag with its closing tag, such as the VPN file's `<cert>`, is not a placeholder. */
  const placeholdersIn = (code: string) =>
    [...new Set(code.match(PLACEHOLDER))].filter(
      (placeholder) => !code.includes(`</${placeholder.slice(1)}`),
    );

  const misnamedPlaceholders = (markdown: string) =>
    [...markdown.matchAll(FENCE)].flatMap(([, , words, code]) => {
      const named = findEditPlaceholders(words) ?? [];
      const firstLine = code.trim().split('\n')[0];
      return [
        ...placeholdersIn(code)
          .filter((placeholder) => !named.includes(placeholder))
          .map((placeholder) => `${placeholder} not named for: ${firstLine}`),
        ...named
          .filter((placeholder) => !code.includes(placeholder))
          .map(
            (placeholder) => `${placeholder} named but not in: ${firstLine}`,
          ),
      ];
    });

  const misnamedOnPages = (servers: IWaveServer[]) =>
    servers.flatMap((server) =>
      [
        ...Object.entries(SERVER_SECTIONS).map(
          ([name, section]) => [name, section(server)] as const,
        ),
        ...Object.entries(WAVE_SECTIONS).map(
          ([name, section]) => [name, section({ servers: [server] })] as const,
        ),
      ].flatMap(([name, markdown]) =>
        misnamedPlaceholders(markdown).map((problem) => `${name}: ${problem}`),
      ),
    );

  beforeEach(() => {
    vi.stubEnv('AWS_DEPLOYMENT', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('name every placeholder in them, and nothing else', () => {
    expect([...new Set(misnamedOnPages(SERVERS))]).toEqual([]);
  });

  it('name every placeholder in them, and nothing else, with MAT in AWS peering with the VPCs', () => {
    vi.stubEnv('AWS_DEPLOYMENT', '1');
    vi.stubEnv('MAT_VPC_ID', 'vpc-0123456789abcdef0');
    const peered = SERVERS.map((server) => ({
      ...server,
      ...(server.usesNativeBackup
        ? { migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE }
        : {}),
      targetVpcCidr: '10.1.0.0/16',
      matVpc: {
        accountId: '444455556666',
        region: 'us-west-2',
        cidr: '10.0.0.0/16',
        vpcId: 'vpc-0123456789abcdef0',
      },
    }));
    const unknown: IWaveServer = {
      ...SERVER,
      migrationStrategy: SQLSERVER_NATIVE_BACKUP_RESTORE,
      accountId: ACCOUNT_PLACEHOLDER,
      region: REGION_PLACEHOLDER,
    };

    expect([...new Set(misnamedOnPages([...peered, unknown]))]).toEqual([]);
  });
});
