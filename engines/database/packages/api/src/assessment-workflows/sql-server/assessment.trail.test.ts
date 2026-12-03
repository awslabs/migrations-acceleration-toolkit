/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * Unit test for event-trail preservation on an unexpected (non-domain) error.
 *
 * When a transient AWS SDK error (e.g. "Could not load credentials from any
 * providers") escapes the sizing phase, the assessment must convert it into
 * the standard error result carrying the current phase and the trail
 * accumulated so far — rather than rethrowing raw and collapsing into an
 * empty-trail UNKNOWN_ERROR downstream.
 */
import { describe, it, expect, vi } from 'vitest';

// Mock the SDK-backed instance lookup so sizing throws a raw credential error.
vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 20, gp3: 20, io1: 20, io2: 20 }),
  filterInstanceTypes: vi.fn(async () => {
    throw new Error('Could not load credentials from any providers');
  }),
  getInstanceSpec: vi.fn(),
  selectBestInstance: vi.fn(),
  computeLicensePricing: vi.fn(),
  getInstancePricing: vi.fn(),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
  // Re-exported so assessment.ts's `instanceof EngineVersionNotAvailableError`
  // check resolves against the same class the module would export.
  EngineVersionNotAvailableError: class EngineVersionNotAvailableError extends Error {},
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

import { getSqlServerAssessment } from './assessment.js';
import type {
  SqlServerAssessmentInput,
  SqlServerAssessmentQuestionnaires,
} from '../types';

const input: SqlServerAssessmentInput = {
  databaseVersion: '15.0.4000',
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
      totalStorage: 100,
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
  environment: undefined,
  optimiseForLicense: false,
};

describe('getSqlServerAssessment — unexpected error trail preservation', () => {
  it('reports the failing phase and preserves the accumulated trail', async () => {
    const result = await getSqlServerAssessment(input, questionnaires);

    expect(result.error).toBeDefined();
    expect(result.error?.phase).toBe('sizing');
    // Keeps the UNKNOWN_ERROR code so BPMN routing to the review task is
    // unchanged; the fix is that the trail and phase are now populated.
    expect(result.error?.code).toBe('UNKNOWN_ERROR');
    expect(result.error?.message).toContain('credentials');

    // The trail must contain the phases reached before the failure, not be empty.
    expect(result.eventTrail.length).toBeGreaterThan(1);
    expect(
      result.eventTrail.some((e) =>
        e.includes('Unexpected error during sizing'),
      ),
    ).toBe(true);
  });
});
