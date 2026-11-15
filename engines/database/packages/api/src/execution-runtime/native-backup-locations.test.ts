/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { REGION_PLACEHOLDER } from '../schema/execution-settings.js';
import { assertSafePlan, s3Endpoint } from './native-backup-locations.js';
import { S3_BACKUP_PLAN } from './native-backup-plan.test-support.js';

describe('s3Endpoint', () => {
  it('refuses a bucket or region that would end the SQL or command it goes into', () => {
    expect(() =>
      s3Endpoint({ bucketName: "bucket'] x", region: 'us-east-1' }),
    ).toThrow(/bucket/);
    expect(() =>
      s3Endpoint({ bucketName: 'bucket', region: "us-east-1'; x" }),
    ).toThrow(/region/);
  });
});

describe('assertSafePlan', () => {
  it('takes a region code, or exactly the placeholder the pages show, and nothing that would end the SQL or command it goes into', () => {
    for (const region of [
      "us-east-1'",
      'us-east-1; DROP DATABASE x',
      '$(x)',
      'us-east-1\nGO',
      ' <region>',
      '<region>x',
    ]) {
      expect(() => assertSafePlan({ ...S3_BACKUP_PLAN, region })).toThrow(
        /region/,
      );
    }
    expect(() =>
      assertSafePlan({ ...S3_BACKUP_PLAN, region: REGION_PLACEHOLDER }),
    ).not.toThrow();
    expect(() =>
      assertSafePlan({ ...S3_BACKUP_PLAN, bucketName: "bucket']" }),
    ).toThrow(/bucket/);
  });
});
