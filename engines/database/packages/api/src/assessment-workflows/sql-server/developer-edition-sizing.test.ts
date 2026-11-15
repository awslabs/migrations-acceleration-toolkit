/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * End-to-end sizing test for Developer Edition sources: confirms the sizing step
 * drops classes Developer Edition doesn't support for the target version before
 * ranking, so only supported classes can be recommended — and that non-Developer
 * editions are unaffected.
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

// A candidate pool where the cheapest overall option (m7i.large) is NOT
// supported by Developer Edition on 2019 — exactly the defect scenario.
// m6i.xlarge is the cheapest supported option.
const candidatePool: RdsInstanceSpec[] = [
  candidate('db.m7i.large', 2, 0.1),
  candidate('db.m6i.large', 2, 0.15),
  candidate('db.m6i.xlarge', 4, 0.3),
  candidate('db.r6i.xlarge', 4, 0.4),
  candidate('db.m7i.xlarge', 4, 0.2),
];

const filterInstanceTypes = vi.fn(async () => candidatePool);
// Use the real ranking so the "cheapest eligible" behaviour is exercised.
const selectBestInstance = vi.fn(
  (instanceTypes: RdsInstanceSpec[]): RdsInstanceSpec =>
    [...instanceTypes].sort(
      (a, b) =>
        (a.pricing?.onDemandHourlyUSD ?? 0) -
        (b.pricing?.onDemandHourlyUSD ?? 0),
    )[0],
);
const getInstanceSpec = vi.fn();
// The live Developer class list from the RDS Custom fleet. Mirrors the real
// custom-sqlserver-se set for 2019: m6i from large up, no m7i.
const getDeveloperEditionInstanceClasses = vi.fn(async () => ({
  classes: new Set([
    'db.m6i.large',
    'db.m6i.xlarge',
    'db.r6i.xlarge',
    'db.m5.large',
    'db.m5.xlarge',
  ]),
  source: 'rds-custom-orderable' as const,
  pricingEdition: 'Developer',
}));

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  // Re-exported so assessment.ts's `instanceof EngineVersionNotAvailableError`
  // check in the sizing catch resolves against a real class.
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

describe('getSqlServerAssessment sizing for Developer Edition', () => {
  it('recommends the cheapest supported class, never an unsupported one', async () => {
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Developer Edition' },
      questionnaires,
    );

    expect(result.error).toBeUndefined();
    // A non-Enterprise Developer source maps to Developer SE, which supports
    // m6i from large up, so m6i.large is eligible and cheapest. The m7i family
    // is not supported for Developer on 2019 and is dropped.
    expect(result.sizing?.instanceType).toBe('db.m6i.large');

    const rankedTypes = (
      selectBestInstance.mock.calls[0][0] as RdsInstanceSpec[]
    ).map((c) => c.instanceType);
    expect(rankedTypes).toEqual([
      'db.m6i.large',
      'db.m6i.xlarge',
      'db.r6i.xlarge',
    ]);
    expect(rankedTypes).not.toContain('db.m7i.large');
    expect(rankedTypes).not.toContain('db.m7i.xlarge');
  });

  it('uses the published Developer pricing classes for 2025', async () => {
    // 2025 has no custom-sqlserver-* template, so the classes come from the
    // 'Standard Developer' price rows instead.
    getDeveloperEditionInstanceClasses.mockResolvedValueOnce({
      classes: new Set(['db.m8i.large', 'db.r7i.xlarge']),
      source: 'published-pricing' as const,
      pricingEdition: 'Standard Developer',
    });
    filterInstanceTypes.mockResolvedValueOnce([
      candidate('db.m6i.xlarge', 4, 0.5), // dropped: no 2025 SE Developer price
      candidate('db.m8i.large', 2, 0.12), // priced + cheapest
      candidate('db.r7i.xlarge', 4, 0.3),
    ]);

    const result = await getSqlServerAssessment(
      {
        ...baseInput,
        databaseVersion: '17',
        databaseEdition: 'Developer Edition',
      },
      questionnaires,
    );

    expect(result.error).toBeUndefined();
    expect(result.sizing?.instanceType).toBe('db.m8i.large');
    const rankedTypes = (
      selectBestInstance.mock.calls[0][0] as RdsInstanceSpec[]
    ).map((c) => c.instanceType);
    expect(rankedTypes).toEqual(['db.m8i.large', 'db.r7i.xlarge']);
    expect(rankedTypes).not.toContain('db.m6i.xlarge');
    // The trail names the pricing edition it costed from.
    expect(result.eventTrail?.join(' ')).toContain(
      "publishes 'Standard Developer' pricing",
    );
  });

  it('reports no recommendation when AWS supplies no Developer classes', async () => {
    getDeveloperEditionInstanceClasses.mockResolvedValueOnce(undefined);

    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Developer Edition' },
      questionnaires,
    );

    expect(result.error?.code).toBe('SIZING_NO_MATCHING_INSTANCE_FOUND');
    expect(result.eventTrail?.join(' ')).toContain('are unavailable from AWS');
  });

  it('does not restrict candidates for a Standard Edition source', async () => {
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Standard Edition' },
      questionnaires,
    );

    expect(result.error).toBeUndefined();
    // No Developer-Edition restriction: the cheapest overall (m7i.large) wins.
    expect(result.sizing?.instanceType).toBe('db.m7i.large');
    const rankedPool = selectBestInstance.mock.calls[0][0] as RdsInstanceSpec[];
    expect(rankedPool).toHaveLength(candidatePool.length);
    // No Developer restriction is announced for a non-Developer recommendation.
    expect(result.eventTrail?.join(' ')).not.toContain(
      'Restricting instance candidates accordingly',
    );
  });

  it('records the Developer restriction and the class source once in the trail', async () => {
    const result = await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Developer Edition' },
      questionnaires,
    );

    const trail = result.eventTrail ?? [];
    // Jim's review ask: the restriction itself is stated, so it reaches the report.
    expect(
      trail.filter((l) =>
        l.includes('Recommended edition is Developer Edition (SE)'),
      ),
    ).toHaveLength(1);
    // ...and the class source is stated exactly once per sizing pass.
    expect(
      trail.filter((l) => l.includes('came from the live AWS API')),
    ).toHaveLength(1);
  });

  it('queries the sqlserver-ee engine for a Developer Edition source', async () => {
    // Developer Edition's supported instance classes (m6i/r6i) are only
    // orderable under the `sqlserver-ee` engine; querying `sqlserver-se`
    // (Standard) returns a smaller class set that excludes them, which would
    // leave sizing with no eligible candidate. Assert the orderable-instance
    // lookup is done against `sqlserver-ee`.
    await getSqlServerAssessment(
      { ...baseInput, databaseEdition: 'Developer Edition' },
      questionnaires,
    );

    const criteria = filterInstanceTypes.mock.calls[0][0] as {
      engine: string;
    };
    expect(criteria.engine).toBe('sqlserver-ee');
  });
});
