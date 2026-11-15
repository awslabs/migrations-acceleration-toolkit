/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RdsInstanceSpec } from '../types';

// ─── Mock the RDS client used by the sizing step ───────────────────────────────
// We don't hit AWS in unit tests. filterInstanceTypes returns a single cheap
// candidate; getInstanceSpec returns whatever class is requested so we can
// assert the instance-type override path looks up the chosen class.

const baseSpec: RdsInstanceSpec = {
  instanceType: 'db.r5.large',
  vCPU: 2,
  memoryGiB: 16,
  storageOptions: [
    {
      storageType: 'gp3',
      maxStorageGiB: 64000,
      maxIops: 256000,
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
  vCPU: 64,
  memoryGiB: 512,
}));

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 10, gp3: 20, io1: 100, io2: 100 }),
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (...args: unknown[]) => selectBestInstance(...args),
  getInstanceSpec: (...args: unknown[]) =>
    getInstanceSpec(args[0] as string, args[1]),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
}));

import { getOracleAssessment } from './assessment.js';
import type {
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
} from '../types';

const input: OracleAssessmentInput = {
  databaseVersion: '19',
  databaseEdition: 'Enterprise Edition',
  featureUsage: [],
  isRACCluster: false,
  sourcePlatform: 'linux',
  utilisationMetrics: {
    database: {
      cpu: { average: 1, max: 1 },
      memory: { sgaAndPga: 8 },
      iops: { average: 100, max: 200 },
      storage: { allocated: 200, used: 100 },
      throughput: { average: 50, max: 100 },
    },
    instance: {
      vCPUCount: 4,
      cpu: { average: 1, max: 1 },
      memory: { total: 16, free: 8 },
      totalStorage: 200,
      nodes: 1,
      iops: { average: 100, max: 200 },
      throughput: { average: 50, max: 100 },
      racCluster: false,
    },
  },
};

const questionnaires: OracleAssessmentQuestionnaires = {
  isIsvCotsApplication: false,
  isCompatibleWithMinimumVersion: true,
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: false,
  osLevelAccessRequired: false,
  systemAccessRequired: false,
  preferLicenseIncluded: false,
  optimiseForLicense: false,
  isReadReplicaRequired: false,
  preferEnterpriseEdition: false,
  allTableHavePK: true,
  tablesWithoutPK: 0,
  minimalCutoverDowntimeRequired: false,
  preferGoldenGate: false,
  requireMultiAZ: false,
  targetAWSRegion: 'us-east-1',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getOracleAssessment with recommendation overrides', () => {
  it('runs the normal chain when no overrides are given', async () => {
    const result = await getOracleAssessment(input, questionnaires);
    expect(result.error).toBeUndefined();
    expect(filterInstanceTypes).toHaveBeenCalledOnce();
    expect(getInstanceSpec).not.toHaveBeenCalled();
    expect(result.sizing?.instanceType).toBe('db.r5.large');
  });

  it('honors an instance-type override by looking up that exact class', async () => {
    const result = await getOracleAssessment(input, questionnaires, {
      instanceType: 'db.r5.4xlarge',
    });
    expect(result.error).toBeUndefined();
    expect(getInstanceSpec).toHaveBeenCalledOnce();
    expect(filterInstanceTypes).not.toHaveBeenCalled();
    // Derived vCPU/memory come from the overridden class, not a manual value.
    expect(result.sizing?.instanceType).toBe('db.r5.4xlarge');
    expect(result.sizing?.vCPU).toBe(64);
    expect(result.sizing?.memoryGiB).toBe(512);
  });

  it('honors a target-platform override of ec2 by ending with a specialist error (no throw on version)', async () => {
    const result = await getOracleAssessment(input, questionnaires, {
      targetPlatform: 'ec2',
    });
    expect(result.target?.target).toBe('ec2');
    expect(result.error?.phase).toBe('target-selection');
  });

  it('honors edition and migration-strategy overrides as fixed outputs', async () => {
    const result = await getOracleAssessment(input, questionnaires, {
      edition: 'standard-edition',
      migrationStrategy: 'xtts',
    });
    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('standard-edition');
    expect(result.migration).toBe('xtts');
  });

  it('honors a target-version override and skips the upgrade decision', async () => {
    // currentVersion 19 is already supported; override to 21 to prove the
    // override (not the computed "migrate as-is") wins.
    const result = await getOracleAssessment(input, questionnaires, {
      targetVersion: 21,
    });
    expect(result.error).toBeUndefined();
    expect(result.versionUpgrade?.target).toBe(21);
    expect(result.versionUpgrade?.isUpgradeRequired).toBe(true);
  });

  it('applies storage overrides to the sizing result', async () => {
    const result = await getOracleAssessment(input, questionnaires, {
      storageType: 'io2',
      storageSizeGB: 4000,
      storageIOPS: 50000,
      storageThroughputMiBps: 2000,
    });
    expect(result.error).toBeUndefined();
    expect(result.sizing?.recStorageType).toBe('io2');
    expect(result.sizing?.recStorageSizeGB).toBe(4000);
    expect(result.sizing?.recProvisionedIOPS).toBe(50000);
    expect(result.sizing?.recProvisionedThroughputMiBps).toBe(2000);
  });

  describe('stranded-EBS cost projection', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('projects the stranded EBS cost for DataPump + DMS', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          json: async () => ({
            formatVersion: 'v1.0',
            products: {
              GP3_STORAGE: {
                sku: 'GP3_STORAGE',
                productFamily: 'Database Storage',
                attributes: {
                  databaseEngine: 'Oracle',
                  deploymentOption: 'Single-AZ',
                  volumeType: 'General Purpose-GP3',
                  regionCode: 'us-east-1',
                },
              },
            },
            terms: {
              OnDemand: {
                GP3_STORAGE: {
                  'GP3_STORAGE.TERM': {
                    priceDimensions: {
                      'GP3_STORAGE.TERM.DIM': {
                        unit: 'GB-Mo',
                        pricePerUnit: { USD: '0.08' },
                      },
                    },
                  },
                },
              },
              Reserved: {},
            },
          }),
        })),
      );
      const result = await getOracleAssessment(input, questionnaires, {
        migrationStrategy: 'oracle-data-pump-and-aws-dms',
      });
      expect(result.routeBCostProjection?.strandedGbPerDb).toBe(
        input.utilisationMetrics.database?.storage.used,
      );
    });

    it('projects nothing for a strategy without DMS', async () => {
      const result = await getOracleAssessment(input, questionnaires, {
        migrationStrategy: 'oracle-data-pump',
      });
      expect(result.migration).toBe('oracle-data-pump');
      expect(result.routeBCostProjection).toBeUndefined();
    });
  });
});
