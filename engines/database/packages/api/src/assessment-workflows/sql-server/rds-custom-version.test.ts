/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Regression test for the RDS Custom minimum-version floor. RDS Custom for SQL
 * Server only offers major versions 15 (2019) and 16 (2022), unlike regular RDS
 * which also supports 14 (2017). When a workload routes to RDS Custom (because
 * it uses RDS-unsupported features) and its assessed target version is below 15,
 * sizing must query RDS Custom with version 15 — otherwise the engine-version
 * lookup finds nothing and the assessment fails with
 * "No engine version found for major version 14.00".
 */
import type {
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
  RdsInstanceSpec,
} from '../types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getSqlServerAssessment } from './assessment.js';

function candidate(instanceType: string, vCPU: number): RdsInstanceSpec {
  return {
    instanceType,
    vCPU,
    memoryGiB: vCPU * 8,
    storageOptions: [
      {
        storageType: 'io2',
        maxStorageGiB: 65536,
        maxIops: 256000,
        maxThroughputMBps: 4000,
        supportsAdditionalStorageVolumes: false,
      },
    ],
    pricing: { onDemandHourlyUSD: 1, licenseModel: 'License included' },
  };
}

// Records the criteria passed to filterInstanceTypes so tests can assert the
// engine/version sizing queried. The throwing/return logic lives in the mock
// factory (below) because it must reference EngineVersionNotAvailableError,
// which — like the factory — is hoisted above the module body.
const filterInstanceTypes = vi.fn();
const selectBestInstance = vi.fn(
  (instanceTypes: RdsInstanceSpec[]): RdsInstanceSpec => instanceTypes[0],
);

// The mock factory is hoisted above imports, so the error class must be defined
// inside it. Mirror reality: RDS Custom for SQL Server offers only majors 15/16,
// so a query for the custom engine at 14.00 throws EngineVersionNotAvailableError
// (regular RDS engines at 14.00 resolve normally and return a candidate).
vi.mock('../rds-client', () => {
  class EngineVersionNotAvailableError extends Error {
    constructor(
      public engine: string,
      public majorVersion: string | number,
    ) {
      super(`No engine version found for major version ${majorVersion}`);
      this.name = 'EngineVersionNotAvailableError';
    }
  }
  return {
    getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
    EngineVersionNotAvailableError,
    filterInstanceTypes: (criteria: {
      engine: string;
      engineVersion: string;
    }) => {
      filterInstanceTypes(criteria);
      if (
        criteria.engine.startsWith('custom-') &&
        criteria.engineVersion === '14.00'
      ) {
        throw new EngineVersionNotAvailableError(
          criteria.engine,
          criteria.engineVersion,
        );
      }
      return Promise.resolve([candidate('db.m6i.4xlarge', 16)]);
    },
    selectBestInstance: (...args: unknown[]) =>
      selectBestInstance(args[0] as RdsInstanceSpec[]),
    getInstanceSpec: vi.fn(),
    resolveReadReplicaCount: vi.fn(() => 0),
    resolveReadReplicaSizing: vi.fn(),
  };
});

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

// A v13 (2016) source with an RDS-unsupported feature (Service Broker) so the
// target is RDS Custom. The version-upgrade step lands on 14 (the minimum
// supported), which is below the RDS Custom floor of 15.
const baseInput: SqlServerAssessmentInput = {
  databaseVersion: '13.0.6300.2',
  databaseEdition: 'Enterprise Edition',
  featureUsage: ['Service Broker endpoints'],
  biFeatures: [],
  utilisationMetrics: {
    vCPUCount: 8,
    totalMemory: 64,
    metrics: {
      cpu: { p95: 0.5 },
      memory: { utilisationPercentage: 0.5 },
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

describe('SQL Server RDS Custom minimum version floor', () => {
  it('routes to a DB Specialist SA when an RDS Custom target is assessed below the Custom minimum', async () => {
    // RDS Custom for SQL Server does not offer major 14 (only 15/16). With no
    // 2019+ upgrade planned the target stays at 14, so the engine-version lookup
    // finds nothing and sizing must route to a DB Specialist SA (rather than
    // silently sizing on a version the customer did not choose).
    const result = await getSqlServerAssessment(baseInput, questionnaires);

    // A failed assessment returns only { error, eventTrail } (no target field),
    // so the RDS Custom target is asserted via the error message / sizing query.
    expect(result.error?.phase).toBe('sizing');
    expect(result.error?.code).toBe('SIZING_ENGINE_VERSION_NOT_SUPPORTED');
    expect(result.error?.message).toContain('rds-custom');
    expect(result.error?.message).toContain('AWS DB Specialist SA');
    // Sizing was attempted against the custom engine at the assessed version 14.
    const criteria = filterInstanceTypes.mock.calls[0][0] as {
      engine: string;
      engineVersion: string;
    };
    expect(criteria.engine).toMatch(/^custom-sqlserver-/);
    expect(criteria.engineVersion).toBe('14.00');
    // With no upgrade planned, the message points at upgrading to 2019+.
    expect(result.error?.message).toContain('2019');
  });

  it('keeps the assessed version for a regular RDS target below 15', async () => {
    // No unsupported features → regular RDS; version stays at 14.
    const result = await getSqlServerAssessment(
      { ...baseInput, featureUsage: [] },
      questionnaires,
    );

    expect(result.error).toBeUndefined();
    expect(result.target?.target).toBe('rds');
    expect(result.target?.licenseModel).toBe('li');
    const criteria = filterInstanceTypes.mock.calls[0][0] as {
      engine: string;
      engineVersion: string;
    };
    // Regular (non-Custom) RDS engine, assessed version kept at 14.
    expect(criteria.engine).not.toMatch(/^custom-/);
    expect(criteria.engineVersion).toBe('14.00');
  });
});
