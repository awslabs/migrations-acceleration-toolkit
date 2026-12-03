/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Regression tests for the "engine version not available on the chosen engine"
 * path — e.g. RDS Custom for SQL Server has no template for SQL Server 2016
 * (major 14; only 2019/2022 are offered). Instead of surfacing a bare internal
 * Error as an opaque UNKNOWN_ERROR, the assessment must translate it into a
 * specialist-routed SqlServerAssessmentError (phase 'sizing') with an actionable
 * message — and, when the target is RDS Custom and no 2019+ upgrade is planned,
 * hint that planning an upgrade would let automated sizing proceed.
 */
import { describe, expect, it, vi } from 'vitest';

import type {
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
} from '../types';

// The mock factory is hoisted above imports, so the error class must be defined
// *inside* it. It mirrors the real rds-client export so the assessment's
// `instanceof EngineVersionNotAvailableError` check resolves against this class.
// filterInstanceTypes always throws it, standing in for "no orderable engine
// version for the requested engine + major version".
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
    filterInstanceTypes: vi.fn(async () => {
      throw new EngineVersionNotAvailableError('custom-sqlserver-ee', '14.00');
    }),
    getInstanceSpec: vi.fn(),
    selectBestInstance: vi.fn(),
    getDeveloperEditionInstanceClasses: vi.fn(async () => undefined),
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

import { getSqlServerAssessment } from './assessment.js';
import { SIZING_ERRORS } from './error';

// SQL Server 2016 (major 13) Enterprise source using RDS-unsupported features
// (→ RDS Custom). With no 2019+ upgrade planned the target stays at 14, which
// RDS Custom does not offer.
const input: SqlServerAssessmentInput = {
  databaseVersion: '13.0.6300.2',
  databaseEdition: 'Enterprise Edition',
  featureUsage: ['Service Broker endpoints', 'FILESTREAM'],
  biFeatures: [],
  utilisationMetrics: {
    vCPUCount: 128,
    totalMemory: 512,
    metrics: {
      cpu: { p95: 0.34 },
      memory: { utilisationPercentage: 0.61 },
      iops: { max: 18243, min: 697 },
      maxThroughput: 829,
      totalStorage: 4636,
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
  environment: undefined,
  optimiseForLicense: false,
};

describe('getSqlServerAssessment — engine version not available on RDS Custom', () => {
  it('routes to a DB Specialist SA error instead of an opaque UNKNOWN_ERROR', async () => {
    const result = await getSqlServerAssessment(input, baseQuestionnaires);

    expect(result.error).toBeDefined();
    expect(result.error?.phase).toBe('sizing');
    expect(result.error?.code).toBe(SIZING_ERRORS.ENGINE_VERSION_NOT_SUPPORTED);
    // No longer the bare internal message.
    expect(result.error?.message).not.toContain('No engine version found');
    expect(result.error?.message).toContain('AWS DB Specialist SA');
  });

  it('hints at upgrading to 2019+ when no upgrade is planned', async () => {
    const result = await getSqlServerAssessment(input, baseQuestionnaires);

    expect(result.error?.message).toContain('2019');
    expect(result.eventTrail.some((e) => e.includes('2019'))).toBe(true);
  });

  it('omits the upgrade hint when a 2019+ upgrade is already planned', async () => {
    // With upgrade planned the target is 15 (which RDS Custom supports); force
    // the not-available error anyway to assert the message shape has no hint.
    const result = await getSqlServerAssessment(input, {
      ...baseQuestionnaires,
      isUpgradeTo2019OrNewerPlanned: true,
    });

    expect(result.error?.code).toBe(SIZING_ERRORS.ENGINE_VERSION_NOT_SUPPORTED);
    expect(result.error?.message).not.toContain(
      'Planning an upgrade to SQL Server 2019',
    );
  });
});
