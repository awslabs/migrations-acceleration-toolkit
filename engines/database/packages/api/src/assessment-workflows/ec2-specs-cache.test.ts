/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Tests the per-(region, engine) EC2-spec cache in `getEC2Specs` (exercised via
 * `filterInstanceTypes`). A partial cache hit must fetch only the missing
 * instance classes and MERGE them into the cached map — never replace it (which
 * would drop already-fetched classes and force redundant DescribeInstanceTypes
 * calls, the opposite of this change's goal). Driven through the public
 * `filterInstanceTypes` since `getEC2Specs` is module-private.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

import type { FilterCriteria } from './types';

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

vi.mock('./pricing-client', () => ({
  getPricingMap: vi.fn(async () => new Map()),
  getInstanceSpecsFromPricing: vi.fn(async () => undefined),
  getInstanceSpecsMapFromPricing: vi.fn(async () => new Map()),
  getStoragePricing: vi.fn(async () => undefined),
  getOcpuLicenseRates: vi.fn(async () => ({})),
}));

import { filterInstanceTypes } from './rds-client.js';

const VERSIONS_RESPONSE = {
  DBEngineVersions: [
    { MajorEngineVersion: '15.00', EngineVersion: '15.00.4073.23.v1' },
  ],
};

const SPEC = (name: string) => ({
  InstanceType: name,
  VCpuInfo: { DefaultVCpus: 4 },
  MemoryInfo: { SizeInMiB: 32768 },
  NetworkInfo: { NetworkPerformance: 'Up to 10 Gigabit' },
});

/** Instance classes requested via DescribeInstanceTypes across all EC2 calls. */
function requestedEc2Types(): string[] {
  return ec2Send.mock.calls
    .map(([cmd]) => cmd)
    .filter((cmd) => cmd.__type === 'DescribeInstanceTypes')
    .flatMap((cmd) => cmd.input.InstanceTypes as string[]);
}

function criteria(overrides: Partial<FilterCriteria>): FilterCriteria {
  return {
    region: 'ap-south-1',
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

const storageFor = (cls: string) => ({
  DBInstanceClass: cls,
  StorageType: 'gp3',
  MaxStorageSize: 65536,
  MaxIopsPerDbInstance: 256000,
  MaxStorageThroughputPerDbInstance: 4000,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getEC2Specs cache (via filterInstanceTypes)', () => {
  it('fetches only the missing classes on a partial hit and keeps the cached ones', async () => {
    // Unique region isolates this test from other suites' cache entries.
    const region = 'ec2cache-partial-1';

    // Both classes are orderable throughout (the orderable-options result is
    // itself cached, so it must be stable across calls). We vary only the EC2
    // DescribeInstanceTypes response to control what the spec cache holds.
    rdsSend.mockImplementation((cmd) =>
      Promise.resolve(
        cmd.__type === 'DescribeVersions'
          ? VERSIONS_RESPONSE
          : {
              OrderableDBInstanceOptions: [
                storageFor('db.r5.xlarge'),
                storageFor('db.r6i.xlarge'),
              ],
            },
      ),
    );

    // First assessment: EC2 only resolves r5.xlarge (r6i.xlarge unresolved), so
    // the spec cache holds just r5.xlarge.
    ec2Send.mockResolvedValue({ InstanceTypes: [SPEC('r5.xlarge')] });
    await filterInstanceTypes(criteria({ region }));
    // Both orderable classes were requested since nothing was cached yet.
    expect(requestedEc2Types().sort()).toEqual(['r5.xlarge', 'r6i.xlarge']);

    // Second assessment (same region + engine): r5.xlarge is served from cache,
    // so only the still-missing r6i.xlarge hits DescribeInstanceTypes.
    ec2Send.mockClear();
    ec2Send.mockResolvedValue({ InstanceTypes: [SPEC('r6i.xlarge')] });
    await filterInstanceTypes(criteria({ region }));
    expect(requestedEc2Types()).toEqual(['r6i.xlarge']);

    // Third assessment: both classes are now cached (the merge kept r5.xlarge
    // and added r6i.xlarge), so no further DescribeInstanceTypes call is made.
    // A replace-not-merge cache would have dropped r5 and re-fetched it here.
    ec2Send.mockClear();
    await filterInstanceTypes(criteria({ region }));
    expect(requestedEc2Types()).toEqual([]);
  });

  it('serves a fully-cached request without any DescribeInstanceTypes call', async () => {
    const region = 'ec2cache-full-1';
    rdsSend.mockImplementation((cmd) =>
      Promise.resolve(
        cmd.__type === 'DescribeVersions'
          ? VERSIONS_RESPONSE
          : { OrderableDBInstanceOptions: [storageFor('db.r5.xlarge')] },
      ),
    );
    ec2Send.mockResolvedValue({ InstanceTypes: [SPEC('r5.xlarge')] });
    await filterInstanceTypes(criteria({ region }));

    ec2Send.mockClear();
    await filterInstanceTypes(criteria({ region }));
    expect(requestedEc2Types()).toEqual([]);
  });
});
