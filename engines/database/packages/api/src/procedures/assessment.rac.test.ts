/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The inventory record → Oracle assessment mapping, for RAC.
 *
 * The record carries two separate RAC facts and they must not be crossed:
 *   - whether the SOURCE runs RAC, read from `featureUsage` containing
 *     `Real Application Clusters (RAC)` (the record used to carry a duplicate
 *     `isRacCluster` boolean that could disagree with it); and
 *   - whether the TARGET has to run RAC, the `racRequired` questionnaire
 *     answer, which takes precedence over the source either way round.
 *
 * Amazon RDS offers no RAC, so `racRequired` ends in a specialist referral
 * whatever the source runs, and a RAC source whose target does not need RAC is
 * assessed for RDS like any other database.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RdsInstanceSpec } from '../assessment-workflows/types.js';

const spec: RdsInstanceSpec = {
  instanceType: 'db.r5.large',
  vCPU: 2,
  memoryGiB: 16,
  storageOptions: [
    {
      storageType: 'gp3',
      maxStorageGiB: 64000,
      maxIops: 256000,
      maxThroughputMBps: 4000,
      supportsAdditionalStorageVolumes: false,
    },
  ],
  pricing: { onDemandHourlyUSD: 1, licenseModel: 'Bring your own license' },
};

// No AWS in unit tests: sizing resolves to one fixed candidate.
vi.mock('../assessment-workflows/rds-client.js', () => ({
  getMinStorageByType: async () => ({ gp2: 10, gp3: 20, io1: 100, io2: 100 }),
  filterInstanceTypes: vi.fn(async () => [spec]),
  selectBestInstance: vi.fn(() => spec),
  getInstanceSpec: vi.fn(async () => spec),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
  getInstancePricing: vi.fn(async () => undefined),
  computeLicensePricing: vi.fn(async () => undefined),
}));

const { assessOracleRecord } = await import('./assessment.js');

import type { IInventoryRecord } from '../schema/inventory.js';

const RAC = 'Real Application Clusters (RAC)';

function record(overrides: Partial<IInventoryRecord>): IInventoryRecord {
  return {
    dbIdentifier: 'db-1',
    clusterName: 'cluster-1',
    dbEngineVersion: '19',
    dbEngineEdition: 'Enterprise Edition',
    nodeCount: 1,
    pdbCount: 1,
    sgaPgaTotalGb: 8,
    storageAllocatedGb: 150,
    storageUsedGb: 90,
    tableCount: 10,
    viewCount: 5,
    indexCount: 20,
    storedProcCount: 3,
    functionCount: 2,
    triggerCount: 1,
    tablesWithoutPk: 0,
    featureUsage: ['Oracle Multitenant'],
    dbLinkCount: 0,
    saPrivilegeCount: 0,
    jobCount: 0,
    biComponents: [],
    haSetup: 'None',
    eeFeatureUsage: [],
    clusterVcpuCount: 4,
    clusterTotalMemoryGb: 16,
    clusterFreeMemoryGb: 8,
    clusterTotalStorageGb: 200,
    clusterCpuAvgP99: 2,
    clusterCpuMaxP90: 4,
    clusterIopsAvgP99: 500,
    clusterIopsMaxP50: 400,
    clusterThroughputAvgP99: 50,
    clusterThroughputMaxP50: 40,
    clusterNetThroughputAvg: 10,
    clusterNetThroughputMax: 20,
    dbRedoRateAvgP99: 5,
    dbRedoRateMaxP50: 3,
    isCompatibleWithMinimumVersion: true,
    targetAWSRegion: 'us-east-1',
    included: true,
    ...overrides,
  } as IInventoryRecord;
}

describe('assessOracleRecord — source RAC usage vs the target RAC requirement', () => {
  it('refers a RAC source whose target needs RAC to a specialist', async () => {
    const result = await assessOracleRecord(
      record({ featureUsage: ['Oracle Multitenant', RAC], racRequired: true }),
    );

    expect(result.assessmentStatus).toBe('failure');
    expect(result.assessmentErrorCode).toBe(
      'TARGET_SELECTION_CONTACT_SPECIALIST_RAC_EXADATA',
    );
  });

  it('refers a single-instance source whose target needs RAC to a specialist', async () => {
    // The case the old logic got wrong: with only the source's RAC flag to go
    // on, it saw no RAC and happily recommended RDS.
    const result = await assessOracleRecord(
      record({ featureUsage: ['Oracle Multitenant'], racRequired: true }),
    );

    expect(result.assessmentStatus).toBe('failure');
    expect(result.assessmentErrorCode).toBe(
      'TARGET_SELECTION_CONTACT_SPECIALIST_RAC_EXADATA',
    );
  });

  it('assesses a RAC source for RDS when its target does not need RAC', async () => {
    const result = await assessOracleRecord(
      record({
        featureUsage: ['Oracle Multitenant', RAC],
        nodeCount: 2,
        racRequired: false,
      }),
    );

    expect(result.assessmentStatus).toBe('success');
    expect(result.recTargetPlatform).toBe('rds-byol');
  });

  it('assesses a single-instance source for RDS when its target does not need RAC', async () => {
    const result = await assessOracleRecord(
      record({ featureUsage: ['Oracle Multitenant'], racRequired: false }),
    );

    expect(result.assessmentStatus).toBe('success');
    expect(result.recTargetPlatform).toBe('rds-byol');
  });

  it('reads source RAC usage from featureUsage for the RAC memory formula', async () => {
    // A RAC source's SGA+PGA figure is the cluster total, so the per-node
    // requirement is (total / nodes) * (1 + 0.2 * (nodes - 1)) — 4.8 GiB of the
    // 8 GiB below over 2 nodes — where a single instance needs all 8 GiB. The
    // trail line is the observable difference, and it now hangs off
    // featureUsage rather than a boolean column of its own.
    const rac = await assessOracleRecord(
      record({
        featureUsage: ['Oracle Multitenant', RAC],
        nodeCount: 2,
        racRequired: false,
      }),
    );
    const single = await assessOracleRecord(
      record({ featureUsage: ['Oracle Multitenant'], racRequired: false }),
    );

    expect(rac.assessmentEventTrail).toContain(
      'RAC cluster detected, adjusting memory calculation for RAC...',
    );
    expect(single.assessmentEventTrail).toContain(
      'Single instance detected, using SGA and PGA values...',
    );
  });

  it('defaults a record with no answer to not needing RAC on the target', async () => {
    // Belt and braces for the `?? false` in the questionnaire mapping: upload
    // fills the answer in, so a record reaching here without one is a hand-made
    // or legacy one, and it must not blow up or silently assume Yes.
    const result = await assessOracleRecord(
      record({ featureUsage: ['Oracle Multitenant', RAC], nodeCount: 2 }),
    );

    expect(result.assessmentStatus).toBe('success');
    expect(result.recTargetPlatform).toBe('rds-byol');
  });
});
