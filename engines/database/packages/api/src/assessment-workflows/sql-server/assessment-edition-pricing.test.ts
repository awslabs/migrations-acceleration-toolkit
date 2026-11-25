/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  FilterCriteria,
  RdsInstanceSpec,
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
} from '../types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getSqlServerAssessment } from './assessment.js';

const baseSpec: RdsInstanceSpec = {
  instanceType: 'db.m6i.2xlarge',
  vCPU: 8,
  memoryGiB: 32,
  storageOptions: [
    {
      storageType: 'gp3',
      maxStorageGiB: 16000,
      maxIops: 256000,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
  ],
  pricing: { onDemandHourlyUSD: 5.096, licenseModel: 'License included' },
};

const filterInstanceTypes = vi.fn(async () => [baseSpec]);
const selectBestInstance = vi.fn(() => baseSpec);
const getInstanceSpec = vi.fn(async () => baseSpec);

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  // Re-exported so assessment.ts's `instanceof EngineVersionNotAvailableError`
  // check resolves against a real class.
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (...args: unknown[]) => selectBestInstance(...args),
  getInstanceSpec: (...args: unknown[]) => getInstanceSpec(...args),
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

/**
 * Enterprise source whose utilisation sits comfortably inside Standard
 * Edition's limits (5.2 vCPU, 28.8 GB) and uses no Enterprise-only features,
 * so the assessment downgrades it to Standard Edition. This mirrors the
 * real-world $9.344-vs-$5.096 report: the recommendation says "Standard" but
 * must also be *priced* as Standard.
 */
const enterpriseInput: SqlServerAssessmentInput = {
  databaseVersion: '15',
  databaseEdition: 'Enterprise Edition',
  featureUsage: [],
  biFeatures: [],
  utilisationMetrics: {
    vCPUCount: 8,
    totalMemory: 32,
    metrics: {
      cpu: { p95: 0.65 },
      memory: { utilisationPercentage: 0.9 },
      iops: { max: 4500, min: 100 },
      maxThroughput: 512,
      totalStorage: 1500,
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
  requireMultiAZ: true,
  targetAWSRegion: 'us-east-1',
};

function engineUsedForSizing(): string {
  // sizeRdsInstance forwards its engine to filterInstanceTypes via the
  // FilterCriteria; capturing that argument tells us which edition SKU the
  // instance was priced against.
  const criteria = filterInstanceTypes.mock.calls[0]?.[0] as
    | FilterCriteria
    | undefined;
  return criteria?.engine ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SQL Server edition drives the pricing engine (regression: $9.344 → $5.096)', () => {
  it('prices an Enterprise-source-but-downgraded workload with the Standard SKU', async () => {
    const result = await getSqlServerAssessment(
      enterpriseInput,
      questionnaires,
    );

    expect(result.error).toBeUndefined();
    // The recommendation downgrades to Standard...
    expect(result.edition).toBe('standard-edition');
    // ...and the instance must be sized/priced against the Standard engine,
    // not the (much pricier) Enterprise engine that produced $9.344.
    expect(engineUsedForSizing()).toMatch(/sqlserver-se$/);
    expect(engineUsedForSizing()).not.toMatch(/sqlserver-ee$/);
  });

  it('keeps the Enterprise SKU when requirements exceed Standard limits', async () => {
    const bigInput: SqlServerAssessmentInput = {
      ...enterpriseInput,
      utilisationMetrics: {
        ...enterpriseInput.utilisationMetrics,
        vCPUCount: 80, // 80 * 0.65 = 52 vCPU required > 48 Standard limit
      },
    };

    const result = await getSqlServerAssessment(bigInput, questionnaires);

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('enterprise-edition');
    expect(engineUsedForSizing()).toMatch(/sqlserver-ee$/);
  });

  it('honors an explicit edition override when choosing the pricing engine', async () => {
    const result = await getSqlServerAssessment(
      enterpriseInput,
      questionnaires,
      {
        edition: 'enterprise-edition',
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('enterprise-edition');
    expect(engineUsedForSizing()).toMatch(/sqlserver-ee$/);
  });
});
