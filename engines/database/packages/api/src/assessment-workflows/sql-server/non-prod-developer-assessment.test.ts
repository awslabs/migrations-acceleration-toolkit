/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * End-to-end assessment test for the environment-driven Developer Edition
 * recommendation: a non-production Standard source is recommended Developer
 * Edition, and because that decision is made before sizing, the instance
 * candidate pool is restricted to the classes Developer Edition supports — an
 * unsupported candidate is never recommended even though it is cheapest.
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
  onDemandHourlyUSD: number,
): RdsInstanceSpec {
  return {
    instanceType,
    vCPU,
    memoryGiB: vCPU * 8,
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

const candidatePool: RdsInstanceSpec[] = [
  candidate('db.m7i.large', 2, 0.1),
  candidate('db.m6i.large', 2, 0.15),
  candidate('db.m6i.xlarge', 4, 0.3),
  candidate('db.r6i.xlarge', 4, 0.4),
];

const filterInstanceTypes = vi.fn(async () => candidatePool);
const selectBestInstance = vi.fn(
  (instanceTypes: RdsInstanceSpec[]): RdsInstanceSpec =>
    [...instanceTypes].sort(
      (a, b) =>
        (a.pricing?.onDemandHourlyUSD ?? 0) -
        (b.pricing?.onDemandHourlyUSD ?? 0),
    )[0],
);
const getInstanceSpec = vi.fn();
// Live Developer class list from the RDS Custom fleet (2019 SE): m6i from large
// up, r6i, and no m7i at all.
const getDeveloperEditionInstanceClasses = vi.fn(async () => ({
  classes: new Set(['db.m6i.large', 'db.m6i.xlarge', 'db.r6i.xlarge']),
  source: 'rds-custom-orderable' as const,
  pricingEdition: 'Developer',
}));

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  // Re-exported so assessment.ts's `instanceof EngineVersionNotAvailableError`
  // check resolves against a real class.
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (...args: unknown[]) =>
    selectBestInstance(args[0] as RdsInstanceSpec[]),
  getInstanceSpec: (...args: unknown[]) => getInstanceSpec(...args),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
  getDeveloperEditionInstanceClasses: (...args: unknown[]) =>
    getDeveloperEditionInstanceClasses(...args),
}));

// Engine-correct vCPU per class, as getInstanceSpecsMapFromPricing returns it.
// Mocked so the suite makes no network calls.
const engineSpecs = new Map(
  ['m5', 'm6i', 'm7i', 'm8i', 'r6i', 'r7i', 'x2m'].flatMap((family) =>
    (
      [
        ['large', 2],
        ['xlarge', 4],
        ['2xlarge', 8],
        ['4xlarge', 16],
        ['8xlarge', 32],
        ['12xlarge', 48],
        ['48xlarge', 96],
        ['96xlarge', 192],
      ] as [string, number][]
    ).map(([size, vCPU]) => [
      `db.${family}.${size}`,
      { vCPU, memoryGiB: vCPU * 8 },
    ]),
  ),
);

vi.mock('../pricing-client', () => ({
  getInstanceSpecsMapFromPricing: async () => engineSpecs,
}));

const baseInput: Omit<SqlServerAssessmentInput, 'databaseEdition'> = {
  databaseVersion: '15',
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

const baseQuestionnaires: SqlServerAssessmentQuestionnaires = {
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

describe('getSqlServerAssessment environment-driven Developer recommendation', () => {
  it('does not recommend Developer + License Included when BYOM is unavailable', async () => {
    // Every BYOM gate falls back to License Included, and Developer is
    // published as own-media only — so a Developer recommendation that fails a
    // gate used to be reported, sized and priced as Developer + License
    // Included, a pair AWS does not sell. Here the gate is the recommended
    // major version: 14 (SQL Server 2017) is supported as a target but is not
    // one of the versions offered with BYOM.
    const result = await getSqlServerAssessment(
      {
        ...baseInput,
        databaseVersion: '14',
        databaseEdition: 'Standard Edition',
      },
      {
        ...baseQuestionnaires,
        environment: 'non-prod',
        softwareAssuranceAvailable: true,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.target?.licenseModel).toBe('li');
    // Reverted to the source edition, which License Included does cover.
    expect(result.edition).toBe('standard-edition');
    const trail = result.eventTrail.join('\n');
    expect(trail).toContain('is not offered with BYOM');
    expect(trail).toContain(
      'Developer Edition is only offered with Bring Your Own Media',
    );
  });

  it('does not recommend Developer + License Included when SSRS is required', async () => {
    // The same invalid pair through a different gate — SSRS does not run under
    // BYOM, so the licence falls back and the edition has to follow.
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Enterprise Edition' },
      {
        ...baseQuestionnaires,
        environment: 'non-prod',
        softwareAssuranceAvailable: true,
        requiresSSRS: true,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.target?.licenseModel).toBe('li');
    expect(result.edition).toBe('enterprise-edition');
    expect(result.eventTrail.join('\n')).toContain(
      'Developer Edition is only offered with Bring Your Own Media',
    );
  });

  it('recommends Developer Edition on a supported instance for a non-prod Standard source', async () => {
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Standard Edition' },
      { ...baseQuestionnaires, environment: 'non-prod' },
    );

    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('developer-edition');
    // A Standard source maps to Developer SE, which supports m6i from large up,
    // so m6i.large stays eligible — but the m7i family is not supported at all.
    const rankedTypes = (
      selectBestInstance.mock.calls[0][0] as RdsInstanceSpec[]
    ).map((c) => c.instanceType);
    expect(rankedTypes).toEqual([
      'db.m6i.large',
      'db.m6i.xlarge',
      'db.r6i.xlarge',
    ]);
    expect(rankedTypes).not.toContain('db.m7i.large');
    // Cheapest eligible wins.
    expect(result.sizing?.instanceType).toBe('db.m6i.large');
  });

  it('leaves a prod Standard source on the normal (unconstrained) flow', async () => {
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Standard Edition' },
      { ...baseQuestionnaires, environment: 'prod' },
    );

    expect(result.error).toBeUndefined();
    // No Developer switch: a Standard source stays Standard.
    expect(result.edition).toBe('standard-edition');
    // The full candidate pool is ranked (no Developer restriction applied).
    expect(
      (selectBestInstance.mock.calls[0][0] as RdsInstanceSpec[]).length,
    ).toBe(candidatePool.length);
  });
});
