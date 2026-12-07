/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect } from 'vitest';
import type { IInventoryRecord } from '../schema/inventory.js';
import { iacContext } from './generate-iac.test-support.js';
import { storageAutoscalingThreshold } from './generate-iac.js';

function makeDmsRecord(
  overrides: Partial<IInventoryRecord> = {},
): IInventoryRecord {
  return {
    dbIdentifier: 'db-1',
    // Required: buildIacGenerationContext resolves an engine profile from this
    // and throws rather than assuming Oracle when it is unset.
    sourceEngine: 'oracle',
    clusterName: 'cluster-1',
    dbEngineVersion: '19.0',
    dbEngineEdition: 'Enterprise',
    nodeCount: 1,
    pdbCount: 1,
    sgaPgaTotalGb: 8,
    storageAllocatedGb: 100,
    storageUsedGb: 50,
    tableCount: 10,
    viewCount: 5,
    indexCount: 20,
    storedProcCount: 3,
    functionCount: 2,
    triggerCount: 1,
    tablesWithoutPk: 0,
    featureUsage: [],
    dbLinkCount: 0,
    saPrivilegeCount: 0,
    jobCount: 0,
    biComponents: [],
    haSetup: 'none',
    eeFeatureUsage: [],
    clusterVcpuCount: 4,
    clusterTotalMemoryGb: 16,
    clusterFreeMemoryGb: 8,
    clusterTotalStorageGb: 200,
    clusterCpuAvgP99: 0.5,
    clusterCpuMaxP90: 0.7,
    clusterIopsAvgP99: 100,
    clusterIopsMaxP50: 80,
    clusterThroughputAvgP99: 50,
    clusterThroughputMaxP50: 40,
    clusterNetThroughputAvg: 10,
    clusterNetThroughputMax: 20,
    dbRedoRateAvgP99: 5,
    dbRedoRateMaxP50: 3,
    targetAWSRegion: 'us-east-1',
    included: true,
    assessmentStatus: 'success',
    recMigrationStrategy: 'oracle-data-pump-and-aws-dms',
    recTargetVersion: 19,
    // A DMS migration has to name the schemas it replicates — the selection
    // rules are built from this list (see validateMigrationSchemas).
    migrationSchemas: ['MATSCHEMA', 'MATSCHEMA2'],
    ...overrides,
  } as unknown as IInventoryRecord;
}

const sqlServer: Partial<IInventoryRecord> = {
  sourceEngine: 'sqlserver',
  dbEngineVersion: '15.0',
  recTargetVersion: 15,
  recMigrationStrategy: 'native-backup-restore',
};

describe('storageAutoscalingThreshold', () => {
  it('doubles gp3 storage up to what the engine allows', () => {
    expect(storageAutoscalingThreshold('gp3', 20, 65536)).toBe(40);
    expect(storageAutoscalingThreshold('gp3', 40000, 65536)).toBe(65536);
  });

  // RDS refuses a threshold under 10% above the allocated storage.
  it('leaves autoscaling off when the engine limit leaves no room', () => {
    expect(storageAutoscalingThreshold('gp3', 16000, 16384)).toBeUndefined();
    expect(storageAutoscalingThreshold('gp3', 65536, 65536)).toBeUndefined();
  });

  it('leaves io2 off', () => {
    expect(storageAutoscalingThreshold('io2', 100, 65536)).toBeUndefined();
  });
});

describe('buildIacGenerationContext', () => {
  it("builds RDS Custom with the customer's own media as RDS Custom, and refuses a target it doesn't build", () => {
    const context = iacContext(
      makeDmsRecord({ ...sqlServer, recTargetPlatform: 'rds-byom' }),
    );
    expect(context.target).toBe('rds-custom');
    expect(context.databaseStackName).toBe(`${context.projectName}-rds-custom`);
    expect(() =>
      iacContext(makeDmsRecord({ recTargetPlatform: 'azure-sql' })),
    ).toThrow(/Unrecognised recommended target platform "azure-sql" for db-1/);
  });

  it('does not set DMS-only integration flags for a non-DMS migration strategy, but still sets needsSourceDbSecret in Hybrid mode', () => {
    const context = iacContext(
      makeDmsRecord({
        recMigrationStrategy: 'oracle-data-pump',
      }),
      { workerPlacement: 'option-a', executionMode: 'hybrid' },
    );
    expect(context.needsDms).toBe(false);
    expect(context.rdsIntegration).toBe('oracle-s3');
    // DataPump alone in Hybrid mode still connects to the Source DB to run
    // the Export, so needsSourceDbSecret is not gated by needsDms.
    expect(context.needsSourceDbSecret).toBe(true);
    expect(context.needsVpcWorker).toBe(false);
  });

  it.each([
    ['oracle-data-pump-and-aws-dms', 'hybrid', true, {}],
    ['oracle-data-pump-and-aws-dms', 'dba', false, {}],
    ['native-backup-restore', 'hybrid', true, sqlServer],
    ['native-backup-restore', 'dba', false, sqlServer],
    ['db-mirroring', 'hybrid', false, sqlServer],
  ] as const)(
    'for %s in %s mode, sets needsSourceDbSecret to %s',
    (recMigrationStrategy, executionMode, needed, record) => {
      const context = iacContext(
        makeDmsRecord({ ...record, recMigrationStrategy }),
        { executionMode },
      );
      expect(context.needsSourceDbSecret).toBe(needed);
    },
  );

  it('sets needsVpcWorker for Option A/B but not Option C', () => {
    for (const workerPlacement of ['option-a', 'option-b'] as const) {
      const context = iacContext(makeDmsRecord(), { workerPlacement });
      expect(context.needsVpcWorker).toBe(true);
    }

    const optionC = iacContext(makeDmsRecord(), {
      workerPlacement: 'option-c',
    });
    expect(optionC.needsVpcWorker).toBe(false);
  });

  it('sets workerEphemeral only for Option B', () => {
    const optionB = iacContext(makeDmsRecord(), {
      workerPlacement: 'option-b',
    });
    expect(optionB.workerEphemeral).toBe(true);

    const optionA = iacContext(makeDmsRecord(), {
      workerPlacement: 'option-a',
    });
    expect(optionA.workerEphemeral).toBe(false);
  });

  it('uses the laptop VPN range saved for the server, else the first clear of its VPC', () => {
    const clientVpnCidr = (settings: Parameters<typeof iacContext>[1]) =>
      iacContext(makeDmsRecord(), { workerPlacement: 'option-a', ...settings })
        .clientVpnCidr;

    expect(
      clientVpnCidr({
        targetVpcCidr: '10.1.0.0/16',
        clientVpnCidr: '172.16.12.0/22',
      }),
    ).toBe('172.16.12.0/22');
    expect(clientVpnCidr({ targetVpcCidr: '172.16.0.0/21' })).toBe(
      '172.16.8.0/22',
    );
  });

  it('surfaces the ruMismatchWarning passed via ruInfo', () => {
    const context = iacContext(
      makeDmsRecord(),
      { workerPlacement: 'option-a' },
      { mismatchWarning: 'RU mismatch detected' },
    );
    expect(context.ruMismatchWarning).toBe('RU mismatch detected');
  });

  describe('gp3 IOPS and throughput', () => {
    const gp3 = (
      overrides: Partial<IInventoryRecord>,
      recStoragePerVolumeGiB: number,
      recStorageIOPS: number,
      recStorageThroughputMiBps: number,
    ) => {
      const { primaryIops, primaryThroughputMBps } = iacContext(
        makeDmsRecord({
          recStorageType: 'gp3',
          recStorageVolumeCount: 1,
          recStoragePerVolumeGiB,
          recStorageIOPS,
          recStorageThroughputMiBps,
          ...overrides,
        } as Partial<IInventoryRecord>),
        { workerPlacement: 'option-a' },
      );
      return { iops: primaryIops, throughputMiBps: primaryThroughputMBps };
    };
    it('raises Oracle from 200 GiB above its 12,000 IOPS and 500 MiB/s baseline only', () => {
      expect(gp3({}, 199, 20000, 800)).toEqual({});
      expect(gp3({}, 200, 8000, 400)).toEqual({});
      expect(gp3({}, 500, 200, 1000)).toEqual({
        iops: 12000,
        throughputMiBps: 1000,
      });
      expect(gp3({}, 200, 20000, 600)).toEqual({
        iops: 20000,
        throughputMiBps: 600,
      });
    });

    // RDS refuses gp3 throughput without IOPS: a recommendation of 1080 IOPS
    // and 54 MiB/s once deployed as `storageThroughput: 125` alone.
    it('raises SQL Server above its 3,000 IOPS and 125 MiB/s baseline at any size, with IOPS and throughput together', () => {
      expect(gp3(sqlServer, 100, 1080, 54)).toEqual({});
      expect(gp3(sqlServer, 100, 200, 1000)).toEqual({
        iops: 4000,
        throughputMiBps: 1000,
      });
    });

    it('gives a large SQL Server volume at least 0.5 IOPS per GiB', () => {
      expect(gp3(sqlServer, 10000, 1000, 50)).toEqual({
        iops: 5000,
        throughputMiBps: 125,
      });
    });

    it('keeps SQL Server within 500 IOPS per GiB and 2,000 MiB/s', () => {
      expect(gp3(sqlServer, 20, 50000, 3000)).toEqual({
        iops: 10000,
        throughputMiBps: 2000,
      });
    });
  });

  // The additional volumes are the same size as the primary, so they follow
  // the same rule rather than carrying values the primary was refused.
  it('emits no gp3 values on additional Oracle volumes under 200 GiB', () => {
    const context = iacContext(
      makeDmsRecord({
        recStorageType: 'gp3',
        recStorageVolumeCount: 2,
        recStoragePerVolumeGiB: 100,
        recStorageIOPS: 6000,
        recStorageThroughputMiBps: 250,
      } as Partial<IInventoryRecord>),
      { workerPlacement: 'option-a' },
    );
    expect(context.additionalVolumes).toHaveLength(1);
    expect(context.additionalVolumes[0].iops).toBeUndefined();
    expect(context.additionalVolumes[0].storageThroughput).toBeUndefined();
  });

  // io2 has no throughput property to set at all, so a floor of 0 keeps it
  // undefined rather than inventing one.
  it.each([
    [100, 1000],
    [4000, 2000],
  ])(
    'applies the io2 IOPS floor to %i GiB and does not invent an io2 throughput',
    (storageGiB, floor) => {
      const context = iacContext(
        makeDmsRecord({
          recStorageType: 'io2',
          recStorageVolumeCount: 1,
          recStoragePerVolumeGiB: storageGiB,
          recStorageIOPS: 150,
        } as Partial<IInventoryRecord>),
        { workerPlacement: 'option-a' },
      );
      expect(context.primaryIops).toBe(floor);
      expect(context.primaryThroughputMBps).toBeUndefined();
    },
  );

  it('keeps an optimized-CPU instance class whole', () => {
    const context = iacContext(
      makeDmsRecord({ recInstanceType: 'db.r5.xlarge.tpc2.mem2x' }),
      { workerPlacement: 'option-a' },
    );
    expect(context.instanceType).toBe('db.r5.xlarge.tpc2.mem2x');
    expect(context.ec2InstanceType).toBe('r5.xlarge.tpc2.mem2x');
  });

  // It is rendered into the stacks' source.
  it('refuses an instance type that is not an RDS instance class', () => {
    for (const bad of [
      "db.r5.large'); evil('",
      'r5.large',
      'db.R5.LARGE',
      'db.',
    ]) {
      expect(() =>
        iacContext(makeDmsRecord({ recInstanceType: bad }), {
          workerPlacement: 'option-a',
        }),
      ).toThrow(/is not an RDS instance class/);
    }
  });

  it('lets gp3 storage autoscale to twice what is allocated, and leaves io2 alone', () => {
    const gp3 = iacContext(
      makeDmsRecord({
        recStoragePerVolumeGiB: 300,
      } as Partial<IInventoryRecord>),
      { workerPlacement: 'option-a' },
    );
    expect(gp3.primaryStorageGiB).toBe(300);
    expect(gp3.maxAllocatedStorageGiB).toBe(600);

    const io2 = iacContext(
      makeDmsRecord({
        recStorageType: 'io2',
        recStoragePerVolumeGiB: 300,
      } as Partial<IInventoryRecord>),
      { workerPlacement: 'option-a' },
    );
    expect(io2.maxAllocatedStorageGiB).toBeUndefined();
  });

  // RDS allocates whole GiB; the inventory's Storage Allocated is a decimal.
  it('rounds a fractional storage size up to a whole GiB, and the threshold with it', () => {
    const context = iacContext(
      makeDmsRecord({
        recStoragePerVolumeGiB: undefined,
        storageAllocatedGb: 20.4,
      } as Partial<IInventoryRecord>),
      { workerPlacement: 'option-a' },
    );
    expect(context.primaryStorageGiB).toBe(21);
    expect(context.maxAllocatedStorageGiB).toBe(42);
  });

  // Every execution task reads the Target's region from the record; the stacks
  // used to be pinned to ap-southeast-2 whatever the record said.
  it("puts the stacks in the record's target region", () => {
    const context = iacContext(
      makeDmsRecord({
        targetAWSRegion: 'us-west-2',
      }),
      { workerPlacement: 'option-a' },
    );
    expect(context.region).toBe('us-west-2');
  });

  it('uses sourceServiceName for the DMS Source, falling back to dbIdentifier', () => {
    const build = (overrides: Partial<IInventoryRecord>) =>
      iacContext(makeDmsRecord({ ...overrides }), {
        workerPlacement: 'option-a',
      }).sourceServiceName;
    expect(build({ sourceServiceName: 'ORCLPDB1' })).toBe('ORCLPDB1');
    expect(build({ sourceServiceName: ' ' })).toBe(build({}));
    expect(build({})).toBe(makeDmsRecord().dbIdentifier);
  });

  it('marks the Source as a CDB when it has PDBs', () => {
    const build = (pdbCount: number) =>
      iacContext(makeDmsRecord({ pdbCount }), { workerPlacement: 'option-a' })
        .sourceIsCdb;
    expect(build(2)).toBe(true);
    expect(build(1)).toBe(true);
    expect(build(0)).toBe(false);
  });

  // The Collector writes haSetup as 'None', which the old
  // `haSetup !== 'none'` read as HA, so every Target came out Multi-AZ.
  it.each([
    [{ haSetup: 'None', recRequireMultiAZ: false }, false],
    [{ haSetup: 'Data Guard', recRequireMultiAZ: false }, false],
    [{ haSetup: 'None', recRequireMultiAZ: true }, true],
    [{ haSetup: 'None', requireMultiAZ: true }, true],
    [{ haSetup: 'None' }, false],
  ])('takes Multi-AZ from the Assessment (%o)', (fields, expected) => {
    const context = iacContext(
      makeDmsRecord({
        ...fields,
      } as Partial<IInventoryRecord>),
      { workerPlacement: 'option-a' },
    );
    expect(context.multiAz).toBe(expected);
  });

  it('passes the migration schemas through for a DMS migration', () => {
    const context = iacContext(makeDmsRecord(), {
      workerPlacement: 'option-a',
    });
    expect(context.migrationSchemas).toEqual(['MATSCHEMA', 'MATSCHEMA2']);
  });

  // A wildcard fallback would replicate every schema including
  // SYS/SYSTEM/RDSADMIN, which looks like it works until CDC hits an object
  // with no primary key. Failing at generate time is the point.
  it('refuses to generate a DMS task with no migration schemas', () => {
    expect(() =>
      iacContext(
        makeDmsRecord({
          migrationSchemas: [],
        } as Partial<IInventoryRecord>),
        { workerPlacement: 'option-a' },
      ),
    ).toThrow(/No migrationSchemas recorded/);
  });

  it('rejects a schema name that is not a plain Oracle identifier', () => {
    expect(() =>
      iacContext(
        makeDmsRecord({
          migrationSchemas: ['MATSCHEMA', "BAD'; DROP"],
        } as Partial<IInventoryRecord>),
        { workerPlacement: 'option-a' },
      ),
    ).toThrow(/Invalid Oracle schema name/);
  });

  // DataPump alone never builds selection rules, so requiring the list there
  // would block a migration that has no use for it.
  it('does not require migration schemas for a non-DMS migration', () => {
    const context = iacContext(
      makeDmsRecord({
        recMigrationStrategy: 'oracle-data-pump',
        migrationSchemas: [],
      } as Partial<IInventoryRecord>),
      { workerPlacement: 'option-a' },
    );
    expect(context.migrationSchemas).toEqual([]);
  });
});
