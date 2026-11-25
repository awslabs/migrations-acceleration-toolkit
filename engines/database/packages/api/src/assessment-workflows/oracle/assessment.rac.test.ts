/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
/**
 * The target's RAC requirement, end to end through `getOracleAssessment`.
 *
 * The source's RAC usage is read from `featureUsage`, and whether the TARGET
 * needs RAC is the separate "RAC required" questionnaire answer — which takes
 * precedence over the source either way round:
 *
 *   source RAC | RAC required | target needs RAC
 *   -----------+--------------+-----------------
 *   yes        | no           | no
 *   yes        | yes          | yes
 *   no         | yes          | yes
 *   no         | no           | no
 *
 * RDS offers no RAC, so "yes" ends in a specialist referral. These cases are
 * decided in target-selection, before any AWS call, so the mocked sizing step
 * below is only reached by the two "no" rows.
 */
import { describe, it, expect, vi } from 'vitest';
import type { RdsInstanceSpec } from '../types';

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

vi.mock('../rds-client', () => ({
  getMinStorageByType: async () => ({ gp2: 10, gp3: 20, io1: 100, io2: 100 }),
  filterInstanceTypes: vi.fn(async () => [spec]),
  selectBestInstance: vi.fn(() => spec),
  getInstanceSpec: vi.fn(async () => spec),
  resolveReadReplicaCount: vi.fn(() => 0),
  resolveReadReplicaSizing: vi.fn(),
}));

import { getOracleAssessment } from './assessment.js';
import { TARGET_SELECTION_ERRORS } from './errors.js';
import type {
  OracleAssessmentInput,
  OracleAssessmentQuestionnaires,
} from '../types';

const RAC = 'Real Application Clusters (RAC)';

function inputWith(featureUsage: string[]): OracleAssessmentInput {
  return {
    databaseVersion: '19',
    databaseEdition: 'Enterprise Edition',
    featureUsage,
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
        nodes: featureUsage.includes(RAC) ? 2 : 1,
        iops: { average: 500, max: 1000 },
        throughput: { average: 50, max: 100 },
        racCluster: featureUsage.includes(RAC),
      },
    },
  };
}

function questionnairesWith(
  racRequired: boolean,
): OracleAssessmentQuestionnaires {
  return {
    isIsvCotsApplication: false,
    isCompatibleWithMinimumVersion: true,
    isCOTSApplicationCompatibleWithMinimumSupportedVersion: false,
    osLevelAccessRequired: false,
    systemAccessRequired: false,
    preferLicenseIncluded: false,
    optimiseForLicense: false,
    isReadReplicaRequired: false,
    readReplicaCount: 0,
    preferEnterpriseEdition: false,
    allTableHavePK: true,
    tablesWithoutPK: 0,
    minimalCutoverDowntimeRequired: false,
    preferGoldenGate: false,
    racRequired,
    requireMultiAZ: false,
    targetAWSRegion: 'us-east-1',
    environment: undefined,
  };
}

describe('getOracleAssessment — the target RAC requirement', () => {
  it('refers a RAC source that needs RAC on the target to a specialist', async () => {
    const result = await getOracleAssessment(
      inputWith([RAC]),
      questionnairesWith(true),
    );

    expect(result.error?.code).toBe(
      TARGET_SELECTION_ERRORS.CONTACT_SPECIALIST_RAC,
    );
    expect(result.error?.phase).toBe('target-selection');
  });

  it('refers a single-instance source that needs RAC on the target to a specialist', async () => {
    const result = await getOracleAssessment(
      inputWith(['Oracle Multitenant']),
      questionnairesWith(true),
    );

    expect(result.error?.code).toBe(
      TARGET_SELECTION_ERRORS.CONTACT_SPECIALIST_RAC,
    );
  });

  it('sizes a RAC source for RDS when the target does not need RAC', async () => {
    const result = await getOracleAssessment(
      inputWith([RAC]),
      questionnairesWith(false),
    );

    expect(result.error).toBeUndefined();
    expect(result.target?.target).toBe('rds');
    expect(result.target?.licenseModel).toBe('byol');
  });

  it('sizes a single-instance source for RDS when the target does not need RAC', async () => {
    const result = await getOracleAssessment(
      inputWith(['Oracle Multitenant']),
      questionnairesWith(false),
    );

    expect(result.error).toBeUndefined();
    expect(result.target?.target).toBe('rds');
    expect(result.target?.licenseModel).toBe('byol');
  });
});
