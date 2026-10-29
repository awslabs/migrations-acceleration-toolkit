/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  OracleUtilisationMetrics,
  RdsInstanceSpec,
  SizeRdsInstanceInput,
} from '../types';

const baseSpec: RdsInstanceSpec = {
  instanceType: 'db.r5.large',
  vCPU: 2,
  memoryGiB: 16,
  // Both types are declared so an io2 override resolves a real storage option;
  // with gp3 only, chosenStorage is undefined and the volume plan silently
  // falls back instead of exercising the io2 path.
  //
  // minStorageGiB / maxIopsPerGib stand in for what
  // rds:DescribeOrderableDBInstanceOptions returns, using the documented Oracle
  // limits (gp3 20 GiB / 500 IOPS/GiB, io2 100 GiB / 1000 IOPS/GiB). Oracle RDS
  // is not enabled in the test account, so these could not be captured live the
  // way the SQL Server figures were. Oracle's 200 GiB engine floor dominates
  // both in any case.
  storageOptions: [
    {
      storageType: 'gp3',
      maxStorageGiB: 65536,
      minStorageGiB: 20,
      maxIops: 64000,
      maxIopsPerGib: 500,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
    {
      storageType: 'io2',
      maxStorageGiB: 65536,
      minStorageGiB: 100,
      maxIops: 256000,
      maxIopsPerGib: 1000,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
  ],
  pricing: { onDemandHourlyUSD: 1, licenseModel: 'Bring your own license' },
};

const filterInstanceTypes = vi.fn(async () => [baseSpec]);
const selectBestInstance = vi.fn(() => baseSpec);
const getInstanceSpec = vi.fn(async (instanceClass: string) => ({
  ...baseSpec,
  instanceType: instanceClass,
}));

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 10, gp3: 20, io1: 100, io2: 100 }),
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (...args: unknown[]) => selectBestInstance(...args),
  getInstanceSpec: (...args: unknown[]) =>
    getInstanceSpec(args[0] as string, args[1]),
}));

import { sizeRdsInstance } from './sizing-rds.js';

const metrics: OracleUtilisationMetrics = {
  database: {
    cpu: { average: 1, max: 1 },
    memory: { sgaAndPga: 8 },
    iops: { average: 100, max: 200 },
    storage: { allocated: 1, used: 1 },
    throughput: { average: 50, max: 100 },
  },
  instance: {
    vCPUCount: 4,
    cpu: { average: 1, max: 1 },
    memory: { total: 16, free: 8 },
    totalStorage: 1,
    nodes: 1,
    iops: { average: 100, max: 200 },
    throughput: { average: 50, max: 100 },
    racCluster: false,
  },
};

function makeInput(): SizeRdsInstanceInput {
  return {
    utilisationMetrics: metrics,
    target: 'rds',
    licenseModel: 'byol',
    engine: 'oracle-ee',
    version: 19,
    region: 'us-east-1',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Oracle sizeRdsInstance storage minimums', () => {
  it("raises a tiny computed size to gp3's API minimum of 20 GiB", async () => {
    // Oracle no longer carries an invented 200 GiB floor; the only floor is the
    // API's MinStorageSize for the selected option (gp3 -> 20 in the mock,
    // matching oracle-ee in ap-southeast-2).
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(), trail);
    expect(spec.recStorageType).toBe('gp3');
    expect(spec.recStorageSizeGB).toBe(20);
    expect(trail.some((e) => e.includes('RDS gp3 minimum of 20 GiB'))).toBe(
      true,
    );
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });

  // The override path must be floored too: whatever is reported here is what
  // generate-iac turns into CloudFormation AllocatedStorage, so an unfloored
  // override would emit a size RDS rejects.
  it('raises a 1 GiB manual override to the gp3 API minimum with a note', async () => {
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(), trail, {
      storageSizeGB: 1,
    });
    expect(spec.recStorageSizeGB).toBe(20);
    expect(trail.some((e) => e.includes('raising to 20 GiB'))).toBe(true);
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });

  it('raises a below-minimum io2 override to the API io2 minimum of 100 GiB', async () => {
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(), trail, {
      storageType: 'io2',
      storageSizeGB: 50,
    });
    expect(spec.recStorageType).toBe('io2');
    expect(spec.recStorageSizeGB).toBe(100);
    expect(trail.some((e) => e.includes('raising to 100 GiB'))).toBe(true);
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });
});
