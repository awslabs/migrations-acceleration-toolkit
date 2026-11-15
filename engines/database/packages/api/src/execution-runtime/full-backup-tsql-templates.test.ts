/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  buildBackupSql,
  buildManualFullBackupSql,
} from './full-backup-tsql-templates.js';
import type { IServerBackupPlan } from './native-backup-plan.js';
import {
  BACKUP_PLAN as plan,
  S3_BACKUP_PLAN as s3Plan,
  S3_ENDPOINT as endpoint,
} from './native-backup-plan.test-support.js';

describe('full backups', () => {
  it('starts a log chain that has not started without moving the differential base, and backs up COPY_ONLY once it has', () => {
    const [noChain, chainStarted] = buildBackupSql(plan).split('\nELSE\n');
    const nulDifferential = noChain.indexOf("TO DISK = N'NUL'");

    expect(nulDifferential).toBeGreaterThan(-1);
    expect(noChain.indexOf('IS NULL\nBACKUP DATABASE')).toBeGreaterThan(
      nulDifferential,
    );
    expect(noChain).not.toContain('COPY_ONLY');
    expect(chainStarted).toContain('COPY_ONLY');
  });

  it.each([
    ['the source disk', plan, 'DISK', 'D:\\Backups\\Sales\\full\\', 4],
    ['S3', s3Plan, 'URL', `${endpoint}/Sales/full/`, 10],
  ])(
    'stripes a full backup to %s across its files',
    (_, stripedPlan, deviceType, folder, count) => {
      const devices = buildBackupSql(stripedPlan).match(
        /(DISK|URL) = N'[^']+\.bak'/g,
      );

      expect(new Set(devices)).toEqual(
        new Set(
          Array.from(
            { length: count },
            (_, index) => `${deviceType} = N'${folder}Sales_${index + 1}.bak'`,
          ),
        ),
      );
    },
  );

  it('compresses only when the plan does, and sets the transfer size only for compressed backups to S3', () => {
    const backup = (overrides: Partial<IServerBackupPlan>) =>
      buildBackupSql({ ...s3Plan, ...overrides });

    expect(backup({ compression: false })).not.toMatch(
      /COMPRESSION|MAXTRANSFERSIZE/,
    );
    expect(backup({ compression: true })).toMatch(
      /COMPRESSION.*MAXTRANSFERSIZE/,
    );
    expect(backup({ backupTo: 'source-disk' })).not.toContain(
      'MAXTRANSFERSIZE',
    );
  });

  // Reading back needs CREATE ANY DATABASE, which MAT's login lacks; the S3 key cannot read at all.
  it("checks MAT's backups by their checksums, and reads one back only in the DBA's script to disk", () => {
    expect(buildBackupSql(plan).match(/^WITH .*CHECKSUM/gm)).toHaveLength(2);
    expect(buildBackupSql(plan)).not.toContain('VERIFYONLY');
    expect(buildManualFullBackupSql(plan)).toContain('RESTORE VERIFYONLY');
    expect(buildManualFullBackupSql(s3Plan)).not.toContain('VERIFYONLY');
  });
});
