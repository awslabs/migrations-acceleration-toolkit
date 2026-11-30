/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Regression test for the engine used when querying orderable instance
 * classes. RDS Custom for SQL Server exposes a smaller instance set than
 * regular RDS (no r8i/m7i/r7i), so the orderable-options and engine-version
 * lookups must run against the custom engine verbatim — stripping the
 * `custom-` prefix would surface families RDS Custom cannot provision.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FilterCriteria } from './types';
import { filterInstanceTypes } from './rds-client.js';

// ─── Mock the RDS + EC2 clients ────────────────────────────────────────────
// filterInstanceTypes issues DescribeDBEngineVersions + DescribeOrderable...
// on RDS and DescribeInstanceTypes on EC2. Capture each command and return a
// canned response keyed by command type.

const rdsSend = vi.fn();
const ec2Send = vi.fn();

vi.mock('@aws-sdk/client-rds', () => ({
  RDSClient: vi.fn().mockImplementation(function () {
    return { send: rdsSend };
  }),
  DescribeDBEngineVersionsCommand: vi.fn().mockImplementation(function (input) {
    return { __type: 'DescribeVersions', input };
  }),
  DescribeOrderableDBInstanceOptionsCommand: vi
    .fn()
    .mockImplementation(function (input) {
      return { __type: 'DescribeOrderable', input };
    }),
}));

vi.mock('@aws-sdk/client-ec2', () => ({
  EC2Client: vi.fn().mockImplementation(function () {
    return { send: ec2Send };
  }),
  DescribeInstanceTypesCommand: vi.fn().mockImplementation(function (input) {
    return {
      __type: 'DescribeInstanceTypes',
      input,
    };
  }),
}));

// Pricing dataset is irrelevant to engine selection — stub the same functions
// the sibling suites stub.
vi.mock('./pricing-client', () => ({
  getPricingMap: vi.fn(async () => new Map()),
  getInstanceSpecsFromPricing: vi.fn(async () => undefined),
  getInstanceSpecsMapFromPricing: vi.fn(async () => new Map()),
  getStoragePricing: vi.fn(async () => undefined),
  getOcpuLicenseRates: vi.fn(async () => ({})),
}));

const VERSIONS_RESPONSE = {
  DBEngineVersions: [
    { MajorEngineVersion: '15.00', EngineVersion: '15.00.4073.23.v1' },
  ],
};
const ORDERABLE_RESPONSE = {
  OrderableDBInstanceOptions: [
    {
      DBInstanceClass: 'db.r5.xlarge',
      StorageType: 'gp3',
      MaxStorageSize: 65536,
      MaxIopsPerDbInstance: 256000,
      MaxStorageThroughputPerDbInstance: 4000,
    },
  ],
};
const INSTANCE_TYPES_RESPONSE = {
  InstanceTypes: [
    {
      InstanceType: 'r5.xlarge',
      VCpuInfo: { DefaultVCpus: 4 },
      MemoryInfo: { SizeInMiB: 32768 },
      NetworkInfo: { NetworkPerformance: 'Up to 10 Gigabit' },
    },
  ],
};

function criteria(overrides: Partial<FilterCriteria>): FilterCriteria {
  return {
    region: 'us-east-1',
    minvCPU: 2,
    minMemoryGiB: 8,
    minStorageGiB: 100,
    minThroughput: 0,
    minIOPS: 0,
    storageType: 'gp3',
    engine: 'sqlserver-ee',
    engineVersion: '15.00',
    licenseType: 'rds-li',
    ...overrides,
  };
}

/** Engines passed to every command of the given captured type. */
function enginesFor(type: string): string[] {
  return rdsSend.mock.calls
    .map(([cmd]) => cmd)
    .filter((cmd) => cmd.__type === type)
    .map((cmd) => cmd.input.Engine);
}

beforeEach(() => {
  vi.clearAllMocks();
  rdsSend.mockImplementation((cmd) =>
    Promise.resolve(
      cmd.__type === 'DescribeVersions'
        ? VERSIONS_RESPONSE
        : ORDERABLE_RESPONSE,
    ),
  );
  ec2Send.mockResolvedValue(INSTANCE_TYPES_RESPONSE);
});

describe('filterInstanceTypes engine lookup', () => {
  it('queries orderable options and versions against the custom engine verbatim', async () => {
    // Unique region avoids the module-level orderable/EC2 spec caches.
    await filterInstanceTypes(
      criteria({ engine: 'custom-sqlserver-ee', region: 'us-west-1' }),
    );

    expect(enginesFor('DescribeOrderable')).toContain('custom-sqlserver-ee');
    expect(enginesFor('DescribeVersions')).toContain('custom-sqlserver-ee');
    // Regular engine must never be used for RDS Custom — that is the bug this
    // guards against (it would surface unsupported families like r8i).
    expect(enginesFor('DescribeOrderable')).not.toContain('sqlserver-ee');
  });

  it('uses the engine as-is for a regular (non-custom) engine', async () => {
    await filterInstanceTypes(
      criteria({ engine: 'sqlserver-ee', region: 'eu-west-1' }),
    );

    expect(enginesFor('DescribeOrderable')).toContain('sqlserver-ee');
  });
});
