/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import { landingBucketName, s3BackupKeySecretName } from './landing-bucket.js';

describe('landingBucketName', () => {
  const ACCOUNT = '123456789012';
  const long = 'x'.repeat(60);

  it('keeps a long project name within S3 bucket names, and two that share a start apart', () => {
    expect(landingBucketName(long, ACCOUNT)).toHaveLength(63);
    expect(landingBucketName(`${long}y`, ACCOUNT)).not.toBe(
      landingBucketName(long, ACCOUNT),
    );
  });

  // The stack names its bucket before CloudFormation fills in its account.
  it('names the bucket the stack creates', () => {
    expect(
      landingBucketName(long, '${this.account}').replace(
        '${this.account}',
        ACCOUNT,
      ),
    ).toBe(landingBucketName(long, ACCOUNT));
  });
});

describe('s3BackupKeySecretName', () => {
  it.each(['sql1; curl x | sh', '$(touch pwned)', 'Sales', ''])(
    'refuses a project name sanitizeProjectName() did not make: %j',
    (projectName) => {
      expect(() => s3BackupKeySecretName(projectName)).toThrow(
        'Cannot build the S3 backup key secret name',
      );
    },
  );
});
