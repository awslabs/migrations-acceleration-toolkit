/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import {
  MAX_TOTAL_VOLUMES,
  StorageCapacityExceededError,
  buildAdditionalVolumes,
  clampStorageToRdsMinimum,
  planStorageVolumes,
  type VolumePlanInput,
} from './storage-volume-planner';

// A single-volume-capable class (no additional volumes) sizing well under cap.
const singleVolumeInput: VolumePlanInput = {
  storageGiB: 500,
  iops: 12000,
  throughputMiBps: 500,
  primaryMaxGiB: 64000,
  classSupportsMultiVolume: false,
  engine: 'oracle',
};

describe('planStorageVolumes', () => {
  describe('single-volume layouts', () => {
    it('keeps everything on one volume when it fits under the primary cap', () => {
      const plan = planStorageVolumes(singleVolumeInput);
      expect(plan.totalVolumes).toBe(1);
      expect(plan.perVolumeGiB).toBe(500);
      // IOPS/throughput are not split across a single volume.
      expect(plan.perVolumeIops).toBe(12000);
      expect(plan.perVolumeThroughputMiBps).toBe(500);
    });

    it('passes a small total through without inventing a floor', () => {
      // No engine floor is applied here: the total arriving from sizing has
      // already been clamped to the API's MinStorageSize for the chosen option,
      // so re-flooring would only make the plan disagree with the priced total.
      const plan = planStorageVolumes({
        ...singleVolumeInput,
        storageGiB: 20,
      });
      expect(plan.totalVolumes).toBe(1);
      expect(plan.perVolumeGiB).toBe(20);
    });

    it('is engine-agnostic for a single volume', () => {
      for (const engine of ['oracle', 'sqlserver'] as const) {
        const plan = planStorageVolumes({
          ...singleVolumeInput,
          storageGiB: 5,
          engine,
        });
        expect(plan.perVolumeGiB).toBe(5);
      }
    });

    it('omits IOPS and throughput when they are zero', () => {
      const plan = planStorageVolumes({
        ...singleVolumeInput,
        iops: 0,
        throughputMiBps: 0,
      });
      expect(plan.perVolumeIops).toBeUndefined();
      expect(plan.perVolumeThroughputMiBps).toBeUndefined();
    });

    it('treats a multi-volume-capable class with no additionalMaxGiB as single-volume', () => {
      // classSupportsMultiVolume is true but additionalMaxGiB is undefined, so
      // additionalCap collapses to 0 and only the primary volume is available.
      const plan = planStorageVolumes({
        storageGiB: 300,
        iops: 0,
        throughputMiBps: 0,
        primaryMaxGiB: 64000,
        classSupportsMultiVolume: true,
        engine: 'oracle',
      });
      expect(plan.totalVolumes).toBe(1);
    });
  });

  describe('multi-volume layouts', () => {
    const multiVolumeInput: VolumePlanInput = {
      storageGiB: 120000,
      iops: 40000,
      throughputMiBps: 3000,
      primaryMaxGiB: 64000,
      additionalMaxGiB: 64000,
      classSupportsMultiVolume: true,
      engine: 'oracle',
    };

    it('splits storage across the fewest volumes that fit under the per-volume cap', () => {
      // 120000 / 64000 = 1.875 → 2 volumes.
      const plan = planStorageVolumes(multiVolumeInput);
      expect(plan.totalVolumes).toBe(2);
      expect(plan.perVolumeGiB).toBe(Math.ceil(120000 / 2));
    });

    it('splits IOPS and throughput evenly across the volumes', () => {
      const plan = planStorageVolumes(multiVolumeInput);
      expect(plan.perVolumeIops).toBe(Math.ceil(40000 / 2));
      expect(plan.perVolumeThroughputMiBps).toBe(Math.ceil(3000 / 2));
    });

    it('uses the smaller of primary and additional caps as the per-volume cap', () => {
      // additionalMaxGiB (10000) is smaller than primaryMaxGiB (64000), so the
      // effective per-volume cap is 10000: 25000 / 10000 = 2.5 → 3 volumes.
      const plan = planStorageVolumes({
        ...multiVolumeInput,
        storageGiB: 25000,
        additionalMaxGiB: 10000,
      });
      expect(plan.totalVolumes).toBe(3);
    });

    it('fills all four volumes at the boundary', () => {
      // 256000 / 64000 = exactly 4 volumes.
      const plan = planStorageVolumes({
        ...multiVolumeInput,
        storageGiB: 64000 * MAX_TOTAL_VOLUMES,
      });
      expect(plan.totalVolumes).toBe(MAX_TOTAL_VOLUMES);
    });
  });

  describe('capacity limits', () => {
    it('throws StorageCapacityExceededError when storage exceeds the max volume count', () => {
      // 300000 / 64000 = 4.68 → needs 5 volumes, only 4 allowed.
      expect(() =>
        planStorageVolumes({
          storageGiB: 300000,
          iops: 0,
          throughputMiBps: 0,
          primaryMaxGiB: 64000,
          additionalMaxGiB: 64000,
          classSupportsMultiVolume: true,
          engine: 'oracle',
        }),
      ).toThrow(StorageCapacityExceededError);
    });

    it('throws for a single-volume class when storage exceeds the primary cap', () => {
      // Single-volume class: maxVolumes is 1, so anything over primaryMaxGiB fails.
      let caught: unknown;
      try {
        planStorageVolumes({
          ...singleVolumeInput,
          storageGiB: 70000,
          primaryMaxGiB: 64000,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(StorageCapacityExceededError);
      const e = caught as StorageCapacityExceededError;
      expect(e.maxVolumes).toBe(1);
      expect(e.volumesNeeded).toBe(2);
      expect(e.perVolumeCapGiB).toBe(64000);
      expect(e.name).toBe('StorageCapacityExceededError');
    });
  });
});

// Orderable limits exactly as rds:DescribeOrderableDBInstanceOptions reports them
// for sqlserver-se / sqlserver-ee on db.r7i.xlarge in us-east-1 (captured
// 2026-08-14). Tests feed these in the way the sizing code does -- there is no
// hardcoded table in the product for them to fall back on.
const SQLSERVER_API_LIMITS = {
  gp2: { minStorageGiB: 20, maxIopsPerGib: undefined },
  gp3: { minStorageGiB: 20, maxIopsPerGib: 500 },
  io1: { minStorageGiB: 20, maxIopsPerGib: 50 },
  io2: { minStorageGiB: 20, maxIopsPerGib: 1000 },
} as const;

describe('clampStorageToRdsMinimum', () => {
  it('is a no-op when no storage option is supplied', () => {
    // Before candidate filtering the instance class is unknown, so no orderable
    // options have been fetched. Nothing may be invented, in either direction.
    const trail: string[] = [];
    expect(clampStorageToRdsMinimum(1, trail)).toBe(1);
    expect(trail).toHaveLength(0);
  });

  it('does not invent an RDS minimum when the API omitted it', () => {
    // A storage option present in the orderable options but without
    // MinStorageSize/MaxIopsPerGib must not be back-filled from a table.
    const trail: string[] = [];
    expect(
      clampStorageToRdsMinimum(25, trail, {
        storageType: 'io2',
        iops: 90000,
      }),
    ).toBe(25);
    expect(trail).toHaveLength(0);
  });

  it("uses Oracle's real API minimums, which are 20 (gp3) and 100 (io1/io2)", () => {
    // Verified against DescribeOrderableDBInstanceOptions for oracle-ee in
    // ap-southeast-2: gp2 10, gp3 20, io1 100, io2 100. There is no 200.
    const trail: string[] = [];
    expect(
      clampStorageToRdsMinimum(1, trail, {
        storageType: 'gp3',
        minStorageGiB: 20,
      }),
    ).toBe(20);
    expect(
      clampStorageToRdsMinimum(50, [], {
        storageType: 'io2',
        minStorageGiB: 100,
      }),
    ).toBe(100);
    expect(trail.some((e) => e.includes('RDS gp3 minimum of 20 GiB'))).toBe(
      true,
    );
  });

  it('applies the API MinStorageSize when it exceeds the engine floor', () => {
    const trail: string[] = [];
    expect(
      clampStorageToRdsMinimum(20, trail, {
        storageType: 'io2',
        minStorageGiB: 150,
      }),
    ).toBe(150);
    expect(trail.some((e) => e.includes('RDS io2 minimum of 150 GiB'))).toBe(
      true,
    );
  });

  it("accepts SQL Server's real 20 GiB Provisioned IOPS minimum", () => {
    // The API reports MinStorageSize 20 for io1/io2 on SQL Server. The 100 GiB
    // Provisioned IOPS floor is an Oracle/Db2/MySQL/MariaDB/PostgreSQL limit, so
    // a 20 GiB io2 volume is orderable here and must not be raised.
    const trail: string[] = [];
    expect(
      clampStorageToRdsMinimum(20, trail, {
        storageType: 'io2',
        ...SQLSERVER_API_LIMITS.io2,
        iops: 18000,
      }),
    ).toBe(20);
    expect(trail).toHaveLength(0);
  });

  it('leaves a size already above every floor unchanged and adds no note', () => {
    const trail: string[] = [];
    expect(
      clampStorageToRdsMinimum(500, trail, {
        storageType: 'io1',
        minStorageGiB: 100,
        maxIopsPerGib: 50,
        iops: 1000,
      }),
    ).toBe(500);
    expect(trail).toHaveLength(0);
  });

  it('raises to the size implied by the API MaxIopsPerGib', () => {
    // io1 caps at 50 IOPS/GiB, so 18,000 IOPS needs 360 GiB -- 18x the flat
    // 20 GiB minimum. Without this the recommendation is not orderable.
    const trail: string[] = [];
    expect(
      clampStorageToRdsMinimum(20, trail, {
        storageType: 'io1',
        ...SQLSERVER_API_LIMITS.io1,
        iops: 18000,
      }),
    ).toBe(360);
    expect(trail.some((e) => e.includes('50 IOPS/GiB'))).toBe(true);

    // io2 caps at 1000 IOPS/GiB.
    expect(
      clampStorageToRdsMinimum(20, [], {
        storageType: 'io2',
        ...SQLSERVER_API_LIMITS.io2,
        iops: 90000,
      }),
    ).toBe(90);
    // gp3 caps at 500 IOPS/GiB.
    expect(
      clampStorageToRdsMinimum(20, [], {
        storageType: 'gp3',
        ...SQLSERVER_API_LIMITS.gp3,
        iops: 18000,
      }),
    ).toBe(36);
    // gp2 reports no MaxIopsPerGib -- it cannot provision IOPS independently of
    // size -- so no ratio floor applies.
    expect(
      clampStorageToRdsMinimum(20, [], {
        storageType: 'gp2',
        ...SQLSERVER_API_LIMITS.gp2,
        iops: 90000,
      }),
    ).toBe(20);
  });

  it('never returns a size below what planStorageVolumes would provision', () => {
    // The invariant behind the whole helper: for a single-volume layout the
    // clamped total must equal the planner's perVolumeGiB, otherwise the priced
    // size and the deployed size diverge.
    for (const engine of ['oracle', 'sqlserver'] as const) {
      for (const type of ['gp2', 'gp3', 'io1', 'io2'] as const) {
        for (const requested of [1, 20, 50, 100, 199, 200, 500]) {
          for (const iops of [0, 1000, 18000, 90000]) {
            const clamped = clampStorageToRdsMinimum(requested, engine, [], {
              storageType: type,
              ...SQLSERVER_API_LIMITS[type],
              iops,
            });
            const plan = planStorageVolumes({
              storageGiB: clamped,
              iops,
              throughputMiBps: 0,
              primaryMaxGiB: 64000,
              classSupportsMultiVolume: false,
              engine,
            });
            expect(plan.totalVolumes).toBe(1);
            expect(plan.perVolumeGiB).toBe(clamped);
          }
        }
      }
    }
  });
});

describe('buildAdditionalVolumes', () => {
  it('returns an empty array for a single-volume layout', () => {
    const volumes = buildAdditionalVolumes({
      totalVolumes: 1,
      perVolumeGiB: 500,
      storageType: 'gp3',
      perVolumeIops: 12000,
      perVolumeThroughputMiBps: 500,
    });
    expect(volumes).toEqual([]);
  });

  it('builds totalVolumes - 1 additional volumes with sequential names', () => {
    const volumes = buildAdditionalVolumes({
      totalVolumes: 3,
      perVolumeGiB: 40000,
      storageType: 'io2',
      perVolumeIops: 20000,
    });
    expect(volumes).toHaveLength(2);
    expect(volumes.map((v) => v.volumeName)).toEqual([
      'rdsdbdata2',
      'rdsdbdata3',
    ]);
    expect(volumes[0]).toMatchObject({
      storageType: 'io2',
      allocatedGiB: 40000,
      iops: 20000,
    });
  });

  it('builds the maximum of three additional volumes at four total', () => {
    const volumes = buildAdditionalVolumes({
      totalVolumes: MAX_TOTAL_VOLUMES,
      perVolumeGiB: 60000,
      storageType: 'gp3',
    });
    expect(volumes.map((v) => v.volumeName)).toEqual([
      'rdsdbdata2',
      'rdsdbdata3',
      'rdsdbdata4',
    ]);
  });

  it('carries the per-volume throughput through to each additional volume', () => {
    const volumes = buildAdditionalVolumes({
      totalVolumes: 2,
      perVolumeGiB: 40000,
      storageType: 'gp3',
      perVolumeThroughputMiBps: 750,
    });
    expect(volumes[0].storageThroughput).toBe(750);
  });

  it('throws for an unsupported storage type', () => {
    expect(() =>
      buildAdditionalVolumes({
        totalVolumes: 2,
        perVolumeGiB: 40000,
        storageType: 'gp2',
      }),
    ).toThrow(/Unsupported storage type/);
  });

  it('throws when totalVolumes exceeds the maximum', () => {
    expect(() =>
      buildAdditionalVolumes({
        totalVolumes: MAX_TOTAL_VOLUMES + 1,
        perVolumeGiB: 40000,
        storageType: 'gp3',
      }),
    ).toThrow(/exceeds the maximum/);
  });
});
