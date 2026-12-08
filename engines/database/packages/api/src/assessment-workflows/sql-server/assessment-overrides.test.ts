/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
} from '../types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RdsInstanceSpec } from '../types';
import { getSqlServerAssessment } from './assessment.js';

const baseSpec: RdsInstanceSpec = {
  instanceType: 'db.m5.large',
  vCPU: 2,
  memoryGiB: 8,
  storageOptions: [
    {
      storageType: 'gp3',
      maxStorageGiB: 16000,
      maxIops: 256000,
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
  vCPU: 32,
  memoryGiB: 256,
}));

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  // Re-exported so assessment.ts's `instanceof EngineVersionNotAvailableError`
  // check resolves against a real class.
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (...args: unknown[]) => selectBestInstance(...args),
  getInstanceSpec: (...args: unknown[]) =>
    getInstanceSpec(args[0] as string, args[1]),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
}));

/**
 * BYOM eligibility reaches the Pricing API from inside `getSqlServerAssessment`
 * (`getSqlServerByomInstanceClasses`), which this suite does not exercise.
 * Without the stub each test fetches the live pricing dataset — seconds per
 * test, at the mercy of the network, and over the default 5s timeout under
 * load. Only that one export is replaced, so everything else here still runs
 * against the real module.
 */
vi.mock('../pricing-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pricing-client')>()),
  getSqlServerByomInstanceClasses: async () => new Set<string>(),
}));

const input: SqlServerAssessmentInput = {
  databaseVersion: '15',
  databaseEdition: 'Standard Edition',
  featureUsage: [],
  biFeatures: [],
  utilisationMetrics: {
    vCPUCount: 4,
    totalMemory: 16,
    metrics: {
      cpu: { p95: 0.5 },
      memory: { utilisationPercentage: 0.5 },
      iops: { max: 1000, min: 100 },
      maxThroughput: 100,
      totalStorage: 200,
    },
  },
};

const questionnaires: SqlServerAssessmentQuestionnaires = {
  isCOTSApplication: false,
  isCompatibleWithMinimumVersion: true,
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: false,
  osLevelAccessRequired: false,
  systemAccessRequired: false,
  softwareAssuranceAvailable: false,
  isReadReplicaRequired: false,
  isRebuildingIndexesOnlineRequired: false,
  isUpgradeTo2019OrNewerPlanned: false,
  allTableHavePK: true,
  usesSparseColumns: false,
  usesComputedColumns: false,
  usesTemporalTables: false,
  usesColumnLevelEncryption: false,
  usesClusteredColumnStoreIndex: false,
  usesMemoryOptimizedTables: false,
  usesDelayedDurability: false,
  minimalCutoverDowntimeRequired: false,
  requireMultiAZ: false,
  targetAWSRegion: 'us-east-1',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getSqlServerAssessment with recommendation overrides', () => {
  it('runs the normal chain when no overrides are given', async () => {
    const result = await getSqlServerAssessment(input, questionnaires);
    expect(result.error).toBeUndefined();
    expect(filterInstanceTypes).toHaveBeenCalledOnce();
    expect(getInstanceSpec).not.toHaveBeenCalled();
    expect(result.sizing?.instanceType).toBe('db.m5.large');
  });

  it('honors an instance-type override by looking up that exact class', async () => {
    const result = await getSqlServerAssessment(input, questionnaires, {
      instanceType: 'db.m5.8xlarge',
    });
    expect(result.error).toBeUndefined();
    expect(getInstanceSpec).toHaveBeenCalledOnce();
    expect(filterInstanceTypes).not.toHaveBeenCalled();
    expect(result.sizing?.instanceType).toBe('db.m5.8xlarge');
    expect(result.sizing?.vCPU).toBe(32);
    expect(result.sizing?.memoryGiB).toBe(256);
  });

  it('honors a target-platform override of ec2', async () => {
    const result = await getSqlServerAssessment(input, questionnaires, {
      targetPlatform: 'ec2',
    });
    expect(result.target?.target).toBe('ec2');
    expect(result.error?.phase).toBe('target-selection');
  });

  it('honors edition and migration-strategy overrides as fixed outputs', async () => {
    const result = await getSqlServerAssessment(input, questionnaires, {
      edition: 'enterprise-edition',
      migrationStrategy: 'native-backup-restore-replication',
    });
    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('enterprise-edition');
    expect(result.migration).toBe('native-backup-restore-replication');
  });

  it('applies storage overrides to the sizing result', async () => {
    const result = await getSqlServerAssessment(input, questionnaires, {
      storageType: 'io2',
      storageSizeGB: 2000,
      storageIOPS: 40000,
      storageThroughputMiBps: 1500,
    });
    expect(result.error).toBeUndefined();
    expect(result.sizing?.recStorageType).toBe('io2');
    expect(result.sizing?.recStorageSizeGB).toBe(2000);
    expect(result.sizing?.recProvisionedIOPS).toBe(40000);
    expect(result.sizing?.recProvisionedThroughputMiBps).toBe(1500);
  });
});

describe('getSqlServerAssessment minimal-downtime migration decision', () => {
  it('uses native backup & restore when minimal downtime is not required', async () => {
    const result = await getSqlServerAssessment(input, {
      ...questionnaires,
      minimalCutoverDowntimeRequired: false,
    });
    expect(result.error).toBeUndefined();
    expect(result.migration).toBe('native-backup-restore');
  });

  it('adds native replication when minimal downtime is required', async () => {
    const result = await getSqlServerAssessment(input, {
      ...questionnaires,
      minimalCutoverDowntimeRequired: true,
      allTableHavePK: true,
    });
    expect(result.error).toBeUndefined();
    expect(result.migration).toBe('native-backup-restore-replication');
  });
});
