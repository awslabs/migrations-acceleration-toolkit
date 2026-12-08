/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * What the SE2 re-size is allowed to absorb, and what it must not.
 *
 * The re-size runs after `downgradeEdition` so the price matches the edition
 * being recommended. When SE2 has no orderable class the recommendation falls
 * back to the source edition — a priced Enterprise answer beats a failed
 * assessment. But that fallback *changes the recommendation*, and nothing
 * downstream (the DBC request, the calculator estimate, IaC generation) reads
 * the event trail, so it must be reserved for the one condition that means
 * "SE2 cannot be sized". A transient pricing/API failure absorbed here would
 * silently hand back Enterprise BYOL instead of SE2 License Included with no
 * error anywhere.
 */
import type {
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
  RdsInstanceSpec,
} from '../types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const candidate: RdsInstanceSpec = {
  instanceType: 'db.r5.xlarge',
  vCPU: 4,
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
  pricing: { onDemandHourlyUSD: 1, licenseModel: 'Bring your own license' },
};

const filterInstanceTypes = vi.fn(
  async (_criteria: unknown): Promise<RdsInstanceSpec[]> => [candidate],
);

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
  filterInstanceTypes: (...args: unknown[]) => filterInstanceTypes(...args),
  selectBestInstance: (types: RdsInstanceSpec[]) => types[0],
  getInstanceSpec: vi.fn(),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
}));

vi.mock('../pricing-client', () => ({
  getInstanceSpecsMapFromPricing: async () =>
    new Map([['db.r5.xlarge', { vCPU: 4, memoryGiB: 32 }]]),
}));

const { getOracleAssessment } = await import('./assessment.js');
const { OracleAssessmentError, SIZING_ERRORS } = await import('./errors.js');

function input(databaseEdition: string): OracleAssessmentInput {
  return {
    databaseVersion: '19.0',
    databaseEdition,
    featureUsage: [],
    isRACCluster: false,
    sourcePlatform: 'on-premises',
    utilisationMetrics: {
      database: {
        cpu: { average: 4, max: 4 },
        memory: { sgaAndPga: 8 },
        iops: { average: 100, max: 200 },
        storage: { allocated: 200, used: 100 },
        throughput: { average: 50, max: 100 },
      },
      instance: {
        vCPUCount: 64,
        cpu: { average: 10000, max: 10000 },
        memory: { total: 64, free: 32 },
        totalStorage: 200,
        nodes: 1,
        iops: { average: 100, max: 200 },
        throughput: { average: 50, max: 100 },
        racCluster: false,
      },
    },
  };
}

const baseQuestionnaires: OracleAssessmentQuestionnaires = {
  isIsvCotsApplication: false,
  isCompatibleWithMinimumVersion: true,
  isCOTSApplicationCompatibleWithMinimumSupportedVersion: false,
  osLevelAccessRequired: false,
  systemAccessRequired: false,
  preferLicenseIncluded: true,
  optimiseForLicense: false,
  isReadReplicaRequired: false,
  readReplicaCount: 0,
  preferEnterpriseEdition: false,
  allTableHavePK: true,
  tablesWithoutPK: 0,
  minimalCutoverDowntimeRequired: false,
  preferGoldenGate: false,
  requireMultiAZ: false,
  targetAWSRegion: 'us-east-1',
  environment: 'prod',
};

/** Fails only the SE2 re-size; the first (Enterprise) sizing still succeeds. */
function failSe2With(error: unknown) {
  filterInstanceTypes.mockImplementation(async (criteria: unknown) => {
    const { engine } = criteria as { engine: string };
    if (engine === 'oracle-se2') throw error;
    return [candidate];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  filterInstanceTypes.mockResolvedValue([candidate]);
});

describe('Oracle SE2 re-size — which failures are absorbed', () => {
  it('falls back to the source edition when SE2 has no orderable class', async () => {
    failSe2With(
      new OracleAssessmentError(
        SIZING_ERRORS.NO_INSTANCE_FOUND,
        'no SE2 class is orderable in us-east-1',
        'sizing',
      ),
    );

    const result = await getOracleAssessment(
      input('Enterprise Edition'),
      baseQuestionnaires,
    );

    // A priced Enterprise answer, not a failed assessment.
    expect(result.error).toBeUndefined();
    expect(result.edition).toBe('enterprise-edition');
    expect(result.target).toEqual({ target: 'rds', licenseModel: 'byol' });
    expect(result.eventTrail.join('\n')).toContain('Unable to re-size against');
  });

  it('surfaces a transient pricing failure instead of recommending another edition', async () => {
    // Without the error-code check this was absorbed exactly like
    // NO_INSTANCE_FOUND: the assessment "succeeded", reporting Enterprise BYOL
    // for a database whose recommendation is SE2 License Included, with the
    // cause only on a trail nothing downstream reads.
    failSe2With(new Error('ThrottlingException: Rate exceeded'));

    const result = await getOracleAssessment(
      input('Enterprise Edition'),
      baseQuestionnaires,
    );

    expect(result.error).toBeDefined();
    expect(result.error?.message).toContain('Rate exceeded');
    // Crucially NOT silently re-recommended as Enterprise.
    expect(result.eventTrail.join('\n')).not.toContain(
      'Unable to re-size against',
    );
  });

  it('surfaces an assessment error whose code is not NO_INSTANCE_FOUND', async () => {
    // Same class as the absorbed case, different code — which is why this is
    // classified on `code` and not `instanceof OracleAssessmentError`.
    failSe2With(
      new OracleAssessmentError(
        'SIZING_PRICING_UNAVAILABLE',
        'pricing dataset unavailable',
        'sizing',
      ),
    );

    const result = await getOracleAssessment(
      input('Enterprise Edition'),
      baseQuestionnaires,
    );

    expect(result.error).toBeDefined();
    expect(result.error?.message).toContain('pricing dataset unavailable');
    expect(result.eventTrail.join('\n')).not.toContain(
      'Unable to re-size against',
    );
  });
});
