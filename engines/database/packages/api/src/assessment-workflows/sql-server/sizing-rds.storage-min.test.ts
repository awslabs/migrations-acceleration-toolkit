/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  RdsInstanceSpec,
  SizeRdsInstanceInput,
  SqlServerUtilisationMetrics,
} from '../types';

// Single candidate exposing gp3, io1 and io2 so the chosen storage type is always
// orderable regardless of what sizing selects. minStorageGiB and maxIopsPerGib
// are the values rds:DescribeOrderableDBInstanceOptions actually returns for
// sqlserver-se / sqlserver-ee on db.r7i.xlarge in us-east-1 (captured
// 2026-08-14). The sizing code reads its floors exclusively from these, so a
// mock without them would exercise nothing.
const baseSpec: RdsInstanceSpec = {
  instanceType: 'db.m6i.large',
  vCPU: 2,
  memoryGiB: 8,
  storageOptions: [
    {
      storageType: 'gp3',
      maxStorageGiB: 65536,
      minStorageGiB: 20,
      maxIops: 80000,
      maxIopsPerGib: 500,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
    {
      storageType: 'io1',
      maxStorageGiB: 16384,
      minStorageGiB: 20,
      maxIops: 64000,
      maxIopsPerGib: 50,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
    {
      storageType: 'io2',
      maxStorageGiB: 65536,
      minStorageGiB: 20,
      maxIops: 256000,
      maxIopsPerGib: 1000,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
  ],
  pricing: { onDemandHourlyUSD: 1, licenseModel: 'License included' },
};

const filterInstanceTypes = vi.fn(async () => [baseSpec]);
const selectBestInstance = vi.fn(() => baseSpec);
const getInstanceSpec = vi.fn(async (instanceClass: string) => ({
  ...baseSpec,
  instanceType: instanceClass,
}));

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (...args: unknown[]) => selectBestInstance(...args),
  getInstanceSpec: (...args: unknown[]) =>
    getInstanceSpec(args[0] as string, args[1]),
}));

import { sizeRdsInstance } from './sizing-rds.js';

function makeInput(metrics: SqlServerUtilisationMetrics): SizeRdsInstanceInput {
  return {
    utilisationMetrics: metrics,
    target: 'rds',
    licenseModel: 'li',
    engine: 'sqlserver-se',
    version: 15,
    region: 'us-east-1',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SQL Server sizeRdsInstance storage minimums', () => {
  it('keeps a high-IOPS small-storage io2 workload at an orderable size', async () => {
    // 18000 IOPS is well under GP3_MAX_IOPS_PER_VOLUME; io2 is selected by the
    // gp3 ratio rule (18000 > 500 IOPS/GiB × 30 GiB). 30 GiB already clears
    // both io2 floors for SQL Server -- the API-verified flat minimum of 20 GiB
    // and the io2 ratio floor of 18000/1000 = 18 GiB -- so nothing is raised.
    const metrics: SqlServerUtilisationMetrics = {
      vCPUCount: 4,
      totalMemory: 16,
      metrics: {
        cpu: { p95: 0.5 },
        memory: { utilisationPercentage: 0.5 },
        iops: { max: 20000, min: 100 },
        maxThroughput: 100,
        totalStorage: 30,
      },
    };
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(metrics), trail);
    expect(spec.recStorageType).toBe('io2');
    expect(spec.recStorageSizeGB).toBe(30);
    expect(trail.some((e) => e.includes('raising to'))).toBe(false);
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });

  it('raises io2 storage to satisfy the 1000 IOPS/GiB ceiling', async () => {
    // 100000 max IOPS -> 90000 required, above GP3_MAX_IOPS_PER_VOLUME so io2
    // is selected. 30 GiB could not carry 90000 IOPS (30 × 1000 = 30000), so
    // the ratio floor raises it to 90 GiB. This is the constraint that actually
    // makes an io2 recommendation orderable -- the flat 20 GiB minimum does not.
    const metrics: SqlServerUtilisationMetrics = {
      vCPUCount: 4,
      totalMemory: 16,
      metrics: {
        cpu: { p95: 0.5 },
        memory: { utilisationPercentage: 0.5 },
        iops: { max: 100000, min: 100 },
        maxThroughput: 100,
        totalStorage: 30,
      },
    };
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(metrics), trail);
    expect(spec.recStorageType).toBe('io2');
    expect(spec.recStorageSizeGB).toBe(90);
    expect(trail.some((e) => e.includes('1000 IOPS/GiB'))).toBe(true);
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });

  it('does not emit a gp3 minimum note when the storage type is overridden', async () => {
    // The provisional gp3 pre-clamp only exists to give selectStorageType() a
    // realistic size. With storageType overridden it is never consulted, so a
    // "below the RDS gp3 minimum" note would name a type that was never a
    // candidate.
    const metrics: SqlServerUtilisationMetrics = {
      vCPUCount: 4,
      totalMemory: 16,
      metrics: {
        cpu: { p95: 0.5 },
        memory: { utilisationPercentage: 0.5 },
        iops: { max: 1000, min: 100 },
        maxThroughput: 100,
        totalStorage: 200,
      },
    };
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(metrics), trail, {
      storageType: 'io2',
      storageSizeGB: 1,
    });
    expect(spec.recStorageType).toBe('io2');
    // 900 IOPS needs only 1 GiB by ratio, so the 20 GiB flat minimum binds.
    expect(spec.recStorageSizeGB).toBe(20);
    expect(trail.some((e) => e.includes('gp3 minimum'))).toBe(false);
    expect(trail.some((e) => e.includes('raising to 20 GiB'))).toBe(true);
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });

  it('raises an io1 override to the 50 IOPS/GiB ceiling', async () => {
    // io1 caps at 50 IOPS/GiB, so 18000 IOPS needs 360 GiB -- 18x the flat
    // 20 GiB minimum, and the case a flat-floor-only clamp gets badly wrong.
    const metrics: SqlServerUtilisationMetrics = {
      vCPUCount: 4,
      totalMemory: 16,
      metrics: {
        cpu: { p95: 0.5 },
        memory: { utilisationPercentage: 0.5 },
        iops: { max: 20000, min: 100 },
        maxThroughput: 100,
        totalStorage: 30,
      },
    };
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(metrics), trail, {
      storageType: 'io1',
    });
    expect(spec.recStorageType).toBe('io1');
    expect(spec.recStorageSizeGB).toBe(360);
    expect(trail.some((e) => e.includes('50 IOPS/GiB'))).toBe(true);
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });

  it('floors a 1 GiB manual override with an event-trail note', async () => {
    const metrics: SqlServerUtilisationMetrics = {
      vCPUCount: 4,
      totalMemory: 16,
      metrics: {
        cpu: { p95: 0.5 },
        memory: { utilisationPercentage: 0.5 },
        iops: { max: 1000, min: 100 },
        maxThroughput: 100,
        totalStorage: 200,
      },
    };
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(metrics), trail, {
      storageSizeGB: 1,
    });
    // selectStorageType() sees an orderable size because the pre-clamp floors to
    // the engine's API-reported gp3 minimum, so 900 IOPS stays on gp3
    // (20 x 500 = 10,000 ceiling) instead of being pushed to io2.
    expect(spec.recStorageType).toBe('gp3');
    expect(spec.recStorageSizeGB).toBe(20);
    expect(trail.some((e) => e.includes('raising to 20 GiB'))).toBe(true);
    expect(spec.recStoragePerVolumeGiB).toBe(spec.recStorageSizeGB);
  });

  it('leaves an above-minimum size unchanged', async () => {
    const metrics: SqlServerUtilisationMetrics = {
      vCPUCount: 4,
      totalMemory: 16,
      metrics: {
        cpu: { p95: 0.5 },
        memory: { utilisationPercentage: 0.5 },
        iops: { max: 1000, min: 100 },
        maxThroughput: 100,
        totalStorage: 500,
      },
    };
    const trail: string[] = [];
    const spec = await sizeRdsInstance(makeInput(metrics), trail);
    expect(spec.recStorageSizeGB).toBe(500);
    expect(trail.some((e) => e.includes('below the RDS'))).toBe(false);
  });
});
