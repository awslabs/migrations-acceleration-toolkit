/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { SQLSERVER_NATIVE_BACKUP_RESTORE } from '../assessment-workflows/types.js';
import {
  BACKUP_PLAN,
  S3_BACKUP_PLAN,
} from '../execution-runtime/native-backup-plan.test-support.js';
import { findEditPlaceholders } from '../schema/guidance-code-fence.js';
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
  readyToCutOverSection,
  stopApplicationsSection,
  switchApplicationsSection,
} from './sqlserver-cutover-guidance.js';
import {
  applicationsAccessItem,
  clientVpnCertificateItem,
  clientVpnCertificateRemoval,
  deployServerSection,
  rollbackDeploymentSection,
} from './sqlserver-deploy-guidance.js';
import type { IWave, IWaveServer } from './sqlserver-guidance-wave.js';
import {
  otherStrategyFinishSection,
  otherStrategyToCutoverSection,
} from './sqlserver-other-strategy-guidance.js';
import { setUpServerSection } from './sqlserver-set-up-guidance.js';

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
    rollbackDeploymentSection,
    manualFullBackupSection,
    manualFinalLogBackupSection,
    stopApplicationsSection,
    readyToCutOverSection,
    switchApplicationsSection,
    otherStrategyToCutoverSection,
    otherStrategyFinishSection,
    cleanUpSection,
  };
  const WAVE_SECTIONS = {
    clientVpnCertificateItem,
    clientVpnCertificateRemoval,
    finalLogUploadSection: (wave: IWave) => finalLogUploadSection(wave, 'now'),
    applicationsAccessItem,
  };
  const FENCE = /^( *)```\w+(.*)\n([\s\S]*?)\n\1```/gm;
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

  it('name every placeholder in them, and nothing else', () => {
    const misnamed = SERVERS.flatMap((server) =>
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

    expect([...new Set(misnamed)]).toEqual([]);
  });
});
