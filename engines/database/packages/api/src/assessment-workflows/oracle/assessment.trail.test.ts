/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit test for event-trail preservation on an unexpected (non-domain) error in
 * the Oracle assessment. A transient AWS SDK failure escaping the sizing phase
 * must be converted into the standard error result with the phase and the
 * accumulated trail, rather than rethrown raw.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 10, gp3: 20, io1: 100, io2: 100 }),
  filterInstanceTypes: vi.fn(async () => {
    throw new Error('Could not load credentials from any providers');
  }),
  getInstanceSpec: vi.fn(),
  selectBestInstance: vi.fn(),
  computeLicensePricing: vi.fn(),
  getInstancePricing: vi.fn(),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
}));

import { getOracleAssessment } from './assessment.js';
import type {
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
} from '../types';

const input: OracleAssessmentInput = {
  databaseVersion: '19.0.0.0.0',
  databaseEdition: 'Standard Edition',
  featureUsage: [],
  isRACCluster: false,
  sourcePlatform: 'linux',
  utilisationMetrics: {
    database: {
      cpu: { average: 2, max: 4 },
      memory: { sgaAndPga: 8 },
      iops: { average: 500, max: 1000 },
      storage: { allocated: 100, used: 50 },
      throughput: { average: 50, max: 100 },
    },
    instance: {
      vCPUCount: 4,
      cpu: { average: 2, max: 4 },
      memory: { total: 16, free: 8 },
      totalStorage: 200,
      nodes: 1,
      iops: { average: 500, max: 1000 },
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
  environment: undefined,
};

describe('getOracleAssessment — unexpected error trail preservation', () => {
  it('reports the failing phase and preserves the accumulated trail', async () => {
    const result = await getOracleAssessment(input, questionnaires);

    expect(result.error).toBeDefined();
    expect(result.error?.phase).toBe('sizing');
    expect(result.error?.code).toBe('UNKNOWN_ERROR');
    expect(result.eventTrail.length).toBeGreaterThan(1);
    expect(
      result.eventTrail.some((e) =>
        e.includes('Unexpected error during sizing'),
      ),
    ).toBe(true);
  });
});
