/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Regression tests for the SQL Server memory-priority sizing fallback: when no
 * instance satisfies BOTH the vCPU and memory requirements, sizing must not end
 * the workflow. Instead it re-filters on memory only (relaxing vCPU) and picks
 * the class whose vCPU is closest to the requirement, recording the decision in
 * the assessment event trail.
 */
import type {
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
  RdsInstanceSpec,
} from '../types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getSqlServerAssessment } from './assessment.js';

function candidate(
  instanceType: string,
  vCPU: number,
  memoryGiB: number,
  onDemandHourlyUSD: number,
): RdsInstanceSpec {
  return {
    instanceType,
    vCPU,
    memoryGiB,
    storageOptions: [
      {
        storageType: 'gp3',
        maxStorageGiB: 16000,
        maxIops: 256000,
        maxThroughputMBps: 4000,
        supportsAdditionalStorageVolumes: false,
      },
    ],
    pricing: { onDemandHourlyUSD, licenseModel: 'License included' },
  };
}

// Memory-only candidate pool (returned when the vCPU floor is relaxed to 0).
// The requirement is ~40 vCPU: db.x2iedn.8xlarge (32 vCPU) is closest (and
// below the requirement — exactly the superior-CPU relaxation), and it covers
// the memory requirement with headroom. Higher-vCPU classes are farther from
// the requirement, so they must NOT be chosen despite covering memory.
const memoryOnlyPool: RdsInstanceSpec[] = [
  candidate('db.x2iedn.8xlarge', 32, 1024, 10),
  candidate('db.x2iedn.16xlarge', 64, 2048, 20),
  candidate('db.x2iedn.24xlarge', 96, 3072, 30),
];

// filterInstanceTypes is called twice by the fallback: first with the strict
// vCPU floor (returns nothing → triggers the fallback), then with minvCPU: 0
// (returns the memory-only pool).
const filterInstanceTypes = vi.fn(async (criteria: { minvCPU?: number }) =>
  criteria.minvCPU === 0 ? memoryOnlyPool : [],
);
const selectBestInstance = vi.fn(
  (instanceTypes: RdsInstanceSpec[]): RdsInstanceSpec =>
    [...instanceTypes].sort(
      (a, b) =>
        (a.pricing?.onDemandHourlyUSD ?? 0) -
        (b.pricing?.onDemandHourlyUSD ?? 0),
    )[0],
);
const getInstanceSpec = vi.fn();

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  // Re-exported so assessment.ts's `instanceof EngineVersionNotAvailableError`
  // check resolves against a real class.
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
  filterInstanceTypes: (...args: unknown[]) =>
    filterInstanceTypes(args[0] as { minvCPU?: number }),
  selectBestInstance: (...args: unknown[]) =>
    selectBestInstance(args[0] as RdsInstanceSpec[]),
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

// Utilisation that derives ~40 vCPU (50 × 0.8) and ~860 GB memory
// (955.6 × 0.9): no instance covers both, and among the memory-only candidates
// the 32-vCPU class is closest to (and below) the 40 vCPU requirement.
const baseInput: Omit<SqlServerAssessmentInput, 'databaseEdition'> = {
  databaseVersion: '15',
  featureUsage: [],
  biFeatures: [],
  utilisationMetrics: {
    vCPUCount: 50,
    totalMemory: 955.6,
    metrics: {
      cpu: { p95: 0.8 },
      memory: { utilisationPercentage: 0.9 },
      iops: { max: 1000, min: 100 },
      maxThroughput: 100,
      totalStorage: 500,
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
  requireMultiAZ: false,
  targetAWSRegion: 'us-east-1',
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SQL Server memory-priority sizing fallback', () => {
  it('recommends the closest-vCPU instance that meets memory when no both-axis match exists', async () => {
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Standard Edition' },
      questionnaires,
    );

    // The workflow must NOT end without a recommendation.
    expect(result.error).toBeUndefined();
    // Closest vCPU to the ~40 requirement is db.x2iedn.8xlarge (32 vCPU),
    // which also covers the ~860 GB memory requirement with headroom.
    expect(result.sizing?.instanceType).toBe('db.x2iedn.8xlarge');

    // filterInstanceTypes was called twice: strict (no match) then memory-only.
    expect(filterInstanceTypes).toHaveBeenCalledTimes(2);
    // The strict ranker never ran (no both-axis candidates).
    expect(selectBestInstance).not.toHaveBeenCalled();
  });

  it('records the memory-priority fallback decision in the event trail', async () => {
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Standard Edition' },
      questionnaires,
    );

    const trail = (result.eventTrail ?? []).join('\n');
    expect(trail).toContain('No instance satisfies both the vCPU');
    expect(trail).toContain('Falling back to memory-priority sizing');
    expect(trail).toContain('more performant');
    expect(trail).toMatch(/memory-priority fallback is: db\.x2iedn\.8xlarge/);
  });

  it('still fails when the memory requirement itself cannot be met', async () => {
    // Both calls return empty → memory genuinely unsatisfiable.
    filterInstanceTypes.mockImplementation(async () => []);

    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Standard Edition' },
      questionnaires,
    );

    expect(result.error).toBeDefined();
    expect(result.sizing).toBeUndefined();
  });
});
