/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { BACKUP_PLAN } from '../execution-runtime/native-backup-plan.test-support.js';
import { cleanUpSection } from './sqlserver-clean-up-guidance.js';
import {
  deployServerSection,
  rollbackDeploymentSection,
} from './sqlserver-deploy-guidance.js';
import type { IWaveServer } from './sqlserver-guidance-wave.js';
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
    expect(withoutDatabases).not.toMatch(/```\w+\n+```/);
    expect(withoutDatabases).not.toContain('SIMPLE');
  });
});
